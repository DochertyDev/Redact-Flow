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

test('Linux package scans after reload with a read-only backend directory and stops the child', async t => {
  assert.equal(process.platform, 'linux');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redactflow-runtime-'));
  const desktop = path.join(root, 'desktop');
  const unpacked = path.join(desktop, 'dist/linux-unpacked');
  const installed = path.join(unpacked, 'resources/backend');
  t.after(() => {
    if (fs.existsSync(installed)) fs.chmodSync(installed, 0o755);
    fs.rmSync(root, { recursive: true, force: true });
  });
  // No production Node dependencies. Prevent Builder from running a second install.
  fs.mkdirSync(path.join(desktop, 'node_modules'), { recursive: true });
  for (const file of ['main.js', 'backend.js', 'preload.js', 'package.json', 'freshness.js', 'after-pack.js']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(desktop, file));
  }
  const frontendDir = path.resolve(__dirname, '../frontend');
  // Inter 4.001 (rsms/inter@66647c0bb) and its Fontsource distribution
  // carry different copyright notices. Ship both complete OFL texts.
  const notices = ['licenses/Inter.txt', 'licenses/Inter-Fontsource.txt'];
  for (const file of notices) {
    assert.deepEqual(fs.readFileSync(path.join(frontendDir, 'dist', file)),
      fs.readFileSync(path.join(frontendDir, 'public', file)), file);
  }
  fs.cpSync(path.join(frontendDir, 'dist'), path.join(desktop, 'renderer'), { recursive: true });

  // Keep the synthetic child out of both the checkout and any real backend build.
  const backend = path.join(root, 'backend/dist/redactflow-backend');
  fs.mkdirSync(backend, { recursive: true });
  fs.writeFileSync(path.join(backend, 'backend.port'), '8000');
  fs.writeFileSync(path.join(backend, 'redactflow-backend'), `#!/usr/bin/env node
    const fs = require('node:fs');
    fs.writeFileSync(process.env.HOME + '/worker.pid', String(process.pid));
    let buffer = Buffer.alloc(0);
    process.stdin.on('data', chunk => {
      buffer = Buffer.concat([buffer,chunk]);
      if (buffer.length < 4 || buffer.length < 4 + buffer.readUInt32BE()) return;
      const [version,epoch,seq,op,input] = JSON.parse(buffer.subarray(4));
      buffer = Buffer.alloc(0);
      const id = '00000000-0000-4000-8000-000000000001';
      if (op !== 'health' && !(op === 'scan' && input.text === 'synthetic@example.com') &&
          !(op === 'status' && input.token_map_id === id)) process.exit(1);
      const result = op === 'health' ? {status:'healthy'} :
        op === 'status' ? {revision:1, expires_in_ms:60000, retained:[]} : {
        revision: 1, processing_time_ms: 1, additional_occurrences: null, token_map_id: id,
        sanitized_text: '[EMAIL_ADDRESS_1]', tokens: [{
          token: '[EMAIL_ADDRESS_1]', original_value: 'synthetic@example.com',
          start: 0, end: 21, entity_type: 'EMAIL_ADDRESS', score: 1
        }]
      };
      const body = Buffer.from(JSON.stringify([version,epoch,seq,op,200,result]));
      const header = Buffer.alloc(4);
      header.writeUInt32BE(body.length);
      process.stdout.write(Buffer.concat([header,body]));
    });
  `, { mode: 0o755 });

  execFileSync(path.join(__dirname, 'node_modules/.bin/electron-builder'), [
    '--dir', '--publish', 'never', '--config.electronDist=' + path.dirname(require('electron'))
  ], { cwd: desktop, stdio: 'inherit' });

  fs.chmodSync(installed, 0o555);
  fs.chmodSync(path.join(installed, 'backend.port'), 0o444);

  const app = await _electron.launch({
    executablePath: path.join(unpacked, 'redactflow-desktop'),
    args: ['--ozone-platform=headless', '--user-data-dir=' + path.join(root, 'profile')],
    env: { ...process.env, HOME: root, XDG_CONFIG_HOME: root }
  });
  try {
    for (const file of notices) {
      const packaged = await app.evaluate(({ app }, name) =>
        process.getBuiltinModule('fs').readFileSync(app.getAppPath() + '/renderer/' + name, 'utf8'), file);
      assert.equal(packaged, fs.readFileSync(path.join(frontendDir, 'public', file), 'utf8'), file);
    }
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.getByRole('heading', { name: 'RedactFlow' }).waitFor();
    assert.equal(await app.evaluate(() => process.versions.electron), require('./package.json').devDependencies.electron);
    assert.deepEqual(await page.evaluate(() => [
      typeof require, typeof process, typeof window.electron.scan, typeof window.electron.getBackendSession
    ]), ['undefined', 'undefined', 'function', 'undefined']);
    await page.reload();
    // A stale web default must be cancelled by Electron before reaching HTTP.
    const blocked = page.waitForEvent('requestfailed', {
      predicate: request => request.url() === 'http://127.0.0.1:8000/api/health',
      timeout: 3000
    });
    await page.evaluate(() => fetch('http://127.0.0.1:8000/api/health').catch(() => null));
    assert.match((await blocked).failure().errorText, /BLOCKED_BY_CLIENT/);
    await page.locator('input[type=file]').setInputFiles({
      name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic@example.com')
    });
    // Headless Ozone may have a zero-sized viewport. Wait for the file read
    // before dispatching a DOM click without pointer hit testing.
    await page.locator('button:enabled').filter({ hasText: 'Proceed to Sanitization' }).dispatchEvent('click');
    await page.getByRole('button', { name: 'Sanitize', exact: true }).dispatchEvent('click');
    await page.getByText('[EMAIL_ADDRESS_1]').first().waitFor({ timeout: 8000 });
    assert.match(await page.getByRole('timer').innerText(), /Revision 1 · Expires in/);
    assert.equal(fs.readFileSync(path.join(installed, 'backend.port'), 'utf8'), '8000');
  } finally {
    await app.close();
  }
  const pid = Number(fs.readFileSync(path.join(root, 'worker.pid'), 'utf8'));
  for (let i = 0; i < 50 && fs.existsSync('/proc/' + pid); i++) await delay(100);
  assert.equal(fs.existsSync('/proc/' + pid), false);
});
