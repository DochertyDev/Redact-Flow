// Local build receipts detect stale output in a trusted, single-writer checkout.
// They are neither signatures nor a defense against a malicious builder.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.dirname(__dirname);
const backend = path.join(root, 'backend');
const bundle = path.join(backend, 'dist/redactflow-backend');
const receipt = path.join(backend, 'dist/rf2.sha256');
const staged = path.join(backend, 'dist/renderer.sha256');
const renderer = path.join(__dirname, 'renderer');
const vite = path.join(root, 'frontend/dist');
const shell = ['main.js', 'backend.js', 'preload.js'];

function requireMatch(ok) {
  if (!ok) throw new Error('Stale or incomplete desktop build. Rebuild from a clean checkout.');
}

// Hash sorted relative paths and file digests, including dotfiles and empty files.
function digest(directory, inputs = ['.'], source = false) {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(1024 * 1024);
  function visit(name) {
    const file = path.join(directory, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(file).sort()) {
        if (source && entry === '__pycache__') continue;
        visit(path.join(name, entry));
      }
      return;
    }
    requireMatch(stat.isFile());
    const content = createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
      let n;
      while ((n = fs.readSync(fd, buffer))) content.update(buffer.subarray(0, n));
    } finally {
      fs.closeSync(fd);
    }
    hash.update(JSON.stringify([name, content.digest('hex')]));
  }
  inputs.forEach(visit);
  return hash.digest('hex');
}

const inputs = [
  'LICENSE', 'backend/app', 'backend/startup.py', 'backend/desktop_worker.py',
  'backend/offline_suffixes.py', 'backend/backend.spec', 'backend/check_frozen.py',
  'backend/requirements.txt', 'backend/requirements-build.txt', 'backend/build-backend.ps1',
  ...[...shell, 'assets', 'package.json', 'package-lock.json', 'build.js', 'freshness.js', 'after-pack.js'].map(f => 'desktop/' + f),
  'frontend/src', 'frontend/public', 'frontend/index.html', 'frontend/package.json',
  'frontend/package-lock.json', 'frontend/vite.config.ts', 'frontend/postcss.config.js',
  'frontend/tailwind.config.js', 'frontend/tsconfig.json', 'frontend/tsconfig.app.json',
  'frontend/tsconfig.node.json'
];

function sources() {
  return digest(root, inputs, true);
}

function fingerprint(directory) {
  requireMatch(fs.lstatSync(path.join(directory, 'redactflow-backend.exe')).size > 0);
  return sources() + ':' + digest(directory);
}

function freeze() {
  fs.rmSync(receipt, { force: true });
  fs.rmSync(staged, { force: true });
  // A no-op freezer must never cause an existing executable to be probed.
  requireMatch(!fs.existsSync(bundle));
  const before = sources();
  const run = args => execFileSync('python', args, { cwd: backend, stdio: 'inherit' });
  run(['-m', 'PyInstaller', '--clean', '--noconfirm', 'backend.spec']);
  const built = fingerprint(bundle);
  requireMatch(built.startsWith(before + ':'));
  run(['check_frozen.py']);
  requireMatch(built === fingerprint(bundle));
  fs.writeFileSync(receipt, built, { flag: 'wx' });
}

function verify(directory = bundle) {
  const expected = fs.readFileSync(receipt, 'utf8');
  requireMatch(expected === fingerprint(directory));
  return expected;
}

function begin() {
  fs.rmSync(staged, { force: true });
  return verify();
}

// Match this project's Vite output contract, not arbitrary HTML or CSS.
function validateRenderer(directory) {
  function read(file) {
    const data = fs.readFileSync(path.join(directory, file));
    requireMatch(data.length > 0);
    return data;
  }
  const html = read('index.html').toString();
  requireMatch(html.includes('<div id="root"></div>'));
  const scripts = html.match(/<script\b[^>]*>/g) || [];
  const styles = html.match(/<link\b[^>]*rel="stylesheet"[^>]*>/g) || [];
  requireMatch(scripts.length > 0 && styles.length > 0);
  for (const tag of scripts) {
    const src = tag.match(/ src="\.\/(assets\/[\w.-]+\.js)"/);
    requireMatch(src && tag.includes('type="module"') && read(src[1]).toString().trim());
  }
  const font = fs.readFileSync(path.join(root, 'frontend/src/assets/inter/inter-latin-wght-normal.woff2'));
  let found = false;
  for (const tag of styles) {
    const href = tag.match(/ href="\.\/(assets\/[\w.-]+\.css)"/);
    requireMatch(href);
    const css = read(href[1]).toString();
    requireMatch(css.trim());
    for (const [, name] of css.matchAll(/url\(["']?\.\/([\w.-]+\.woff2)["']?\)/g)) {
      requireMatch(read('assets/' + name).equals(font));
      found = true;
    }
  }
  requireMatch(found);
  for (const notice of ['licenses/Inter.txt', 'licenses/Inter-Fontsource.txt']) {
    requireMatch(read(notice).equals(fs.readFileSync(path.join(root, 'frontend/public', notice))));
  }
}

function stage(expected, staging) {
  const fresh = digest(vite);
  requireMatch(expected === verify() && fresh === digest(staging));
  validateRenderer(staging);
  fs.rmSync(renderer, { recursive: true, force: true });
  fs.renameSync(staging, renderer);
  fs.writeFileSync(staged, expected + ':' + fresh);
}

function beforePack({ electronPlatformName }) {
  if (electronPlatformName !== 'win32') return;
  const expected = verify() + ':' + digest(renderer);
  requireMatch(expected === fs.readFileSync(staged, 'utf8'));
}

module.exports = beforePack;
Object.assign(module.exports, { verify, begin, stage, inputs, shell });

if (require.main === module) {
  try {
    if (process.argv[2] === 'freeze') freeze();
    else verify();
  } catch {
    console.error('Windows worker verification failed. Use a fresh checkout and rebuild.');
    process.exitCode = 1;
  }
}
