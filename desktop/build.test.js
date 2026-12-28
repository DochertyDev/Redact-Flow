const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('pack, dist and dist:win require the backend and stage fresh renderer files before packaging', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redactflow-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const desktop = path.join(root, 'desktop');
  const backend = path.join(root, 'backend/dist/redactflow-backend/redactflow-backend.exe');
  const renderer = path.join(desktop, 'renderer/index.html');
  const marker = path.join(desktop, 'packaged');
  fs.mkdirSync(path.dirname(renderer), { recursive: true });
  for (const file of require('./freshness').inputs) {
    fs.cpSync(path.resolve(__dirname, '..', file), path.join(root, file), { recursive: true });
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
    require(require('./package.json').build.beforePack)({ electronPlatformName: 'win32' });
    fs.writeFileSync('packaged', (process.argv[2] || '') + ' ' + fs.readFileSync('renderer/index.html'));
  `);
  fs.writeFileSync(path.join(bin, 'electron-builder.cmd'), '@node record.js %*\r\n');
  fs.writeFileSync(path.join(bin, 'electron-builder'), '#!/bin/sh\nnode record.js "$@"\n', { mode: 0o755 });

  const run = (script, env = process.env) => spawnSync('npm', ['run', script], {
    cwd: desktop, encoding: 'utf8', shell: process.platform === 'win32', env
  });
  // Substitute only Python commands. No fixture executable is ever run.
  const mock = path.join(root, 'python.cjs');
  fs.writeFileSync(mock, `
    const fs = require('node:fs');
    require('node:child_process').execFileSync = (cmd, args) => {
      if (cmd !== 'python') throw Error();
      if (args[1] === 'PyInstaller') {
        fs.mkdirSync('backend/dist/redactflow-backend/_internal', { recursive: true });
        fs.writeFileSync('backend/dist/redactflow-backend/redactflow-backend.exe', 'inert fixture');
        fs.writeFileSync('backend/dist/redactflow-backend/_internal/.snapshot', 'asset');
      } else if (args[0] !== 'check_frozen.py' || process.env.FAIL_PROBE) throw Error();
    };
  `);
  const freeze = env => spawnSync(process.execPath, ['-r', mock, 'desktop/freshness.js', 'freeze'],
    { cwd: root, env: { ...process.env, ...env } });
  assert.notEqual(freeze({ FAIL_PROBE: '1' }).status, 0);
  assert.match(run('pack').stderr, /Unverified Windows worker/);
  assert.notEqual(freeze().status, 0); // Refuse to probe existing output.
  fs.rmSync(path.dirname(backend), { recursive: true });
  assert.equal(freeze().status, 0);
  for (const file of [backend, path.join(path.dirname(backend), '_internal/.snapshot'),
    path.join(root, 'backend/desktop_worker.py'), path.join(root, 'frontend/index.html')]) {
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, 'stale');
    const rejected = spawnSync(process.execPath, ['build.js'], { cwd: desktop, encoding: 'utf8' });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /Unverified Windows worker/);
    assert.equal(fs.existsSync(marker), false);
    fs.writeFileSync(file, original);
  }
  fs.writeFileSync(renderer, 'previous');
  fs.writeFileSync(path.join(dist, 'index.html'), 'obsolete');
  fs.writeFileSync(frontendBuild, '// successful no-op');
  const noop = run('dist');
  assert.notEqual(noop.status, 0);
  assert.match(noop.stderr, /Frontend build did not produce dist\/index.html/);
  assert.equal(fs.readFileSync(renderer, 'utf8'), 'previous');
  assert.equal(fs.existsSync(marker), false);

  const html = '<script type="module" src="./assets/app.js"></script>' +
    '<link rel="stylesheet" href="./assets/app.css"><div id="root"></div>';
  fs.writeFileSync(frontendBuild, `
    const fs = require('node:fs');
    if (process.env.VITE_BACKEND_URL !== '') throw Error();
    fs.mkdirSync('dist/assets', { recursive: true });
    fs.writeFileSync('dist/index.html', process.env.EMPTY_INDEX ? '' : ${JSON.stringify(html)});
    if (!process.env.EMPTY_INDEX) {
      fs.writeFileSync('dist/assets/app.js', 'fresh');
      fs.writeFileSync('dist/assets/app.css', '@font-face{src:url(./inter.woff2)}');
      fs.copyFileSync('src/assets/inter/inter-latin-wght-normal.woff2', 'dist/assets/inter.woff2');
      fs.cpSync('public/licenses', 'dist/licenses', { recursive: true });
      if (process.env.OMIT) fs.unlinkSync('dist/' + process.env.OMIT);
    }
  `);
  const receipt = path.join(root, 'backend/dist/renderer.sha256');
  for (const invalid of [{ EMPTY_INDEX: '1' }, { OMIT: 'assets/app.js' },
    { OMIT: 'assets/inter.woff2' }, { OMIT: 'licenses/Inter-Fontsource.txt' }]) {
    fs.writeFileSync(receipt, 'previous');
    const result = run('pack', { ...process.env, ...invalid });
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(renderer, 'utf8'), 'previous');
    assert.equal(fs.existsSync(receipt), false);
    assert.equal(fs.existsSync(marker), false);
  }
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
    assert.equal(fs.readFileSync(marker, 'utf8'), flag + ' ' + html);
    const context = { electronPlatformName: 'win32', appOutDir: path.join(desktop, 'dist') };
    const config = require(path.join(desktop, 'package.json')).build;
    const beforePack = require(path.join(desktop, config.beforePack));
    const afterPack = require(path.join(desktop, config.afterPack));
    const copy = path.join(context.appOutDir, 'resources/backend');
    fs.cpSync(path.dirname(backend), copy, { recursive: true });
    // Exercise real archives when installed, with a directory stand-in in dependency-free CI.
    let library;
    try { library = require.resolve('@electron/asar'); } catch {}
    const real = library && require(library);
    const asar = path.join(desktop, 'node_modules/@electron/asar');
    fs.mkdirSync(asar, { recursive: true });
    fs.writeFileSync(path.join(asar, 'index.js'), real ? 'module.exports = require(' + JSON.stringify(library) + ')' : `
      const fs = require('node:fs');
      const path = require('node:path');
      const tree = dir => ({ files: Object.fromEntries(fs.readdirSync(dir).map(name => {
        const file = path.join(dir, name);
        return [name, fs.statSync(file).isDirectory() ? tree(file) : { size: fs.statSync(file).size }];
      })) });
      exports.uncache = () => {};
      exports.getRawHeader = archive => ({ header: tree(archive) });
      exports.extractFile = (archive, file) =>
        require('node:fs').readFileSync(require('node:path').join(archive, file));
    `);
    const archive = path.join(context.appOutDir, 'resources/app.asar');
    const source = real ? path.join(desktop, 'archive-source') : archive;
    const pack = async () => { if (real) await real.createPackage(source, archive); };
    for (const file of [...beforePack.shell, 'renderer']) {
      fs.cpSync(path.join(desktop, file), path.join(source, file), { recursive: true });
    }
    await pack();
    afterPack(context);
    const extra = path.join(source, 'renderer/obsolete.js');
    fs.writeFileSync(extra, 'extra');
    await pack();
    assert.throws(() => afterPack(context), /inventory/);
    fs.unlinkSync(extra);
    fs.writeFileSync(path.join(source, 'renderer/index.html'), 'old');
    await pack();
    assert.throws(() => afterPack(context), /Packaged desktop files/);
    fs.writeFileSync(path.join(copy, 'redactflow-backend.exe'), 'old');
    assert.throws(() => afterPack(context), /Stale or incomplete/);
    fs.writeFileSync(renderer, 'old');
    assert.throws(() => beforePack(context), /Stale or incomplete/);
    fs.unlinkSync(marker);
    fs.unlinkSync(backend);
    fs.unlinkSync(path.join(dist, 'index.html'));
  }
});
