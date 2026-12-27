const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

// Use the frontend's locked Playwright and freshly built renderer.
const frontend = createRequire(path.resolve(__dirname, '../frontend/package.json'));
const { _electron } = frontend('@playwright/test');

test('Linux package passes the child port through the isolated preload and stops the child', async t => {
  assert.equal(process.platform, 'linux');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redactflow-runtime-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const desktop = path.join(root, 'desktop');
  // No production Node dependencies. Prevent Builder from running a second install.
  fs.mkdirSync(path.join(desktop, 'node_modules'), { recursive: true });
  for (const file of ['main.js', 'preload.js', 'package.json']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(desktop, file));
  }
  fs.cpSync(path.resolve(__dirname, '../frontend/dist'), path.join(desktop, 'renderer'), { recursive: true });

  // Keep the synthetic child out of both the checkout and any real backend build.
  const backend = path.join(root, 'backend/dist/redactflow-backend');
  fs.mkdirSync(backend, { recursive: true });
  fs.writeFileSync(path.join(backend, 'redactflow-backend.exe'), `#!/usr/bin/env node
    const fs = require('node:fs');
    fs.writeFileSync(__dirname + '/backend.port', '18073');
    process.on('SIGTERM', () => {
      fs.writeFileSync(__dirname + '/stopped', 'yes');
      process.exit(0);
    });
    console.error('Uvicorn running on http://127.0.0.1:18073');
    setInterval(() => {}, 1000);
  `, { mode: 0o755 });

  execFileSync(path.join(__dirname, 'node_modules/.bin/electron-builder'), [
    '--dir', '--publish', 'never', '--config.electronDist=' + path.dirname(require('electron'))
  ], { cwd: desktop, stdio: 'inherit' });

  const unpacked = path.join(desktop, 'dist/linux-unpacked');
  const app = await _electron.launch({
    executablePath: path.join(unpacked, 'redactflow-desktop'),
    args: ['--ozone-platform=headless', '--user-data-dir=' + path.join(root, 'profile')],
    env: { ...process.env, HOME: root, XDG_CONFIG_HOME: root }
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: 'RedactFlow' }).waitFor();
    assert.equal(await app.evaluate(() => process.versions.electron), require('./package.json').devDependencies.electron);
    assert.deepEqual(await page.evaluate(async () => [
      typeof require, typeof process, await window.electron.getBackendPort(),
      typeof window.electron.onBackendPort(() => {})
    ]), ['undefined', 'undefined', 18073, 'undefined']);
    assert.ok((await page.consoleMessages()).some(message =>
      message.text().includes('API base URL successfully set to: http://127.0.0.1:18073/api')));
  } finally {
    await app.close();
  }
  const stopped = path.join(unpacked, 'resources/backend/stopped');
  for (let i = 0; i < 50 && !fs.existsSync(stopped); i++) await delay(100);
  assert.equal(fs.readFileSync(stopped, 'utf8'), 'yes');
});
