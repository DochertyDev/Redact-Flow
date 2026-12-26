const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('pack and dist:win require the backend and stage fresh renderer files before packaging', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redactflow-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const desktop = path.join(root, 'desktop');
  const backend = path.join(root, 'backend/dist/redactflow-backend/redactflow-backend.exe');
  const renderer = path.join(desktop, 'renderer/index.html');
  const marker = path.join(desktop, 'packaged');
  fs.mkdirSync(path.dirname(renderer), { recursive: true });
  fs.mkdirSync(path.dirname(backend), { recursive: true });
  for (const file of ['package.json', 'build.js']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(desktop, file));
  }

  // Exercise the actual npm scripts with a tiny frontend and a recording builder.
  fs.mkdirSync(path.join(root, 'frontend/dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'frontend/package.json'), JSON.stringify({
    scripts: { build: 'node build.js' }
  }));
  fs.writeFileSync(path.join(root, 'frontend/build.js'), `
    require('node:fs').writeFileSync('dist/index.html', 'fresh');
  `);
  const bin = path.join(desktop, 'node_modules/.bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(desktop, 'record.js'), `
    const fs = require('node:fs');
    fs.writeFileSync('packaged', process.argv[2] + ' ' + fs.readFileSync('renderer/index.html'));
  `);
  fs.writeFileSync(path.join(bin, 'electron-builder.cmd'), '@node record.js %*\r\n');
  fs.writeFileSync(path.join(bin, 'electron-builder'), '#!/bin/sh\nnode record.js "$@"\n', { mode: 0o755 });

  for (const [script, flag] of [['pack', '--dir'], ['dist:win', '--win']]) {
    const run = () => spawnSync('npm', ['run', script], {
      cwd: desktop, encoding: 'utf8', shell: process.platform === 'win32'
    });
    fs.writeFileSync(renderer, 'stale');
    const blocked = run();
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /Missing Windows backend executable/);
    assert.equal(fs.readFileSync(renderer, 'utf8'), 'stale');
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(path.join(root, 'frontend/dist/index.html')), false);

    fs.writeFileSync(backend, 'inert fixture');
    const built = run();
    assert.equal(built.status, 0, built.stdout + built.stderr);
    assert.equal(fs.readFileSync(marker, 'utf8'), flag + ' fresh');
    fs.unlinkSync(marker);
    fs.unlinkSync(backend);
    fs.unlinkSync(path.join(root, 'frontend/dist/index.html'));
  }
});
