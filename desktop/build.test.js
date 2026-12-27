const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('pack, dist and dist:win require the backend and stage fresh renderer files before packaging', t => {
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
  const dist = path.join(root, 'frontend/dist');
  const frontendBuild = path.join(root, 'frontend/build.js');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(root, 'frontend/package.json'), JSON.stringify({
    scripts: { build: 'node build.js' }
  }));

  const bin = path.join(desktop, 'node_modules/.bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(desktop, 'record.js'), `
    const fs = require('node:fs');
    fs.writeFileSync('packaged', (process.argv[2] || '') + ' ' + fs.readFileSync('renderer/index.html'));
  `);
  fs.writeFileSync(path.join(bin, 'electron-builder.cmd'), '@node record.js %*\r\n');
  fs.writeFileSync(path.join(bin, 'electron-builder'), '#!/bin/sh\nnode record.js "$@"\n', { mode: 0o755 });

  const run = (script, env = process.env) => spawnSync('npm', ['run', script], {
    cwd: desktop, encoding: 'utf8', shell: process.platform === 'win32', env
  });
  fs.writeFileSync(backend, 'inert fixture');
  fs.writeFileSync(renderer, 'previous');
  fs.writeFileSync(path.join(dist, 'index.html'), 'obsolete');
  fs.writeFileSync(frontendBuild, '// successful no-op');
  const noop = run('dist');
  assert.notEqual(noop.status, 0);
  assert.match(noop.stderr, /Frontend build did not produce dist\/index.html/);
  assert.equal(fs.readFileSync(renderer, 'utf8'), 'previous');
  assert.equal(fs.existsSync(marker), false);

  fs.writeFileSync(frontendBuild, `
    const fs = require('node:fs');
    fs.mkdirSync('dist', { recursive: true });
    fs.writeFileSync('dist/index.html', 'fresh');
  `);
  // Inject a deterministic mid-copy error even on Windows or as root.
  const fault = path.join(desktop, 'fail-copy.cjs');
  fs.writeFileSync(fault, `
    const fs = require('node:fs');
    fs.cpSync = (source, target) => {
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(require('node:path').join(target, 'index.html'), 'partial');
      throw new Error('simulated copy failure');
    };
  `);
  const before = fs.readdirSync(desktop).sort();
  const failed = run('pack', { ...process.env, NODE_OPTIONS: `--require="${fault}"` });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /simulated copy failure/);
  assert.equal(fs.readFileSync(renderer, 'utf8'), 'previous');
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(fs.readdirSync(desktop).sort(), before);
  fs.unlinkSync(backend);
  fs.unlinkSync(path.join(dist, 'index.html'));

  for (const [script, flag] of [['pack', '--dir'], ['dist', ''], ['dist:win', '--win']]) {
    fs.writeFileSync(renderer, 'stale');
    const blocked = run(script);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /Missing Windows backend executable/);
    assert.equal(fs.readFileSync(renderer, 'utf8'), 'stale');
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(path.join(dist, 'index.html')), false);

    fs.writeFileSync(backend, 'inert fixture');
    const built = run(script);
    assert.equal(built.status, 0, built.stdout + built.stderr);
    assert.equal(fs.readFileSync(marker, 'utf8'), flag + ' fresh');
    fs.unlinkSync(marker);
    fs.unlinkSync(backend);
    fs.unlinkSync(path.join(dist, 'index.html'));
  }
});
