// Run only on a fresh, private --dir build. See WINDOWS-CHECK.md.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');

async function digest(file) {
  // Stream the model vectors rather than buffering the entire model.
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function files(root) {
  return fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory())
    .map(entry => {
      assert(entry.isFile(), 'Unexpected link or special file');
      return path.relative(root, path.join(entry.parentPath, entry.name));
    }).sort();
}

async function checkRenderer(app) {
  const frontend = path.resolve(__dirname, '../frontend');
  const dist = path.join(frontend, 'dist');
  const assets = files(dist);
  const font = assets.find(name => name.endsWith('.woff2'));
  assert(font && assets.includes('index.html'));
  assert.equal(await digest(path.join(dist, font)),
    await digest(path.join(frontend, 'src/assets/inter/inter-latin-wght-normal.woff2')));
  for (const notice of ['Inter.txt', 'Inter-Fontsource.txt']) {
    assert.equal(await digest(path.join(dist, 'licenses', notice)),
      await digest(path.join(frontend, 'public/licenses', notice)), notice);
  }
  // Use Electron's own ASAR support. Compare directly with Vite output.
  const packaged = await app.evaluate(({ app }, names) => {
    if (!app.isPackaged || process.arch !== 'x64') throw new Error();
    const fs = process.getBuiltinModule('fs');
    const crypto = process.getBuiltinModule('crypto');
    return names.map(name => crypto.createHash('sha256')
      .update(fs.readFileSync(app.getAppPath() + '/renderer/' + name)).digest('hex'));
  }, assets);
  assert.deepEqual(packaged, await Promise.all(assets.map(name => digest(path.join(dist, name)))));
}

async function roundTrip(page) {
  page.setDefaultTimeout(15000);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const upload = text => page.locator('input[type=file]').setInputFiles({
    name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from(text)
  });
  const original = 'synthetic@example.com';
  await upload(original);
  await click('Proceed to Sanitization');
  await click('Sanitize');
  await page.getByRole('region', { name: 'Masked draft' }).getByText('[EMAIL_ADDRESS_1]').first().waitFor({ timeout: 105000 });
  await page.getByLabel('Mask all highlighted matches').check();
  await click('Prepare export');
  const outgoing = await page.getByLabel('Outgoing text', { exact: true }).innerText();
  assert(/^\[RF:[0-9a-f]{32}:1\]$/.test(outgoing));
  await page.getByLabel(/I reviewed the full outgoing/).check();
  await click('Restore reply');
  await page.getByRole('combobox').selectOption({ index: 1 });
  await upload(outgoing);
  await click('Detokenize');
  await page.getByRole('heading', { name: 'Restored text' }).waitFor();
  await page.getByText(original, { exact: true }).waitFor();
}

async function main() {
  assert(process.platform === 'win32' && process.arch === 'x64');
  const unpacked = path.join(__dirname, 'dist/win-unpacked');
  // Repeat the build hooks before launching even if the directory already exists.
  require('./after-pack')({ electronPlatformName: 'win32', appOutDir: unpacked });
  console.log('Worker and archive verification passed.');
  const frontend = createRequire(path.resolve(__dirname, '../frontend/package.json'));
  const { _electron } = frontend('@playwright/test');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-check-'));
  try {
    const app = await _electron.launch({
      executablePath: path.join(unpacked, 'RedactFlow.exe'),
      args: ['--user-data-dir=' + profile], timeout: 60000
    });
    try {
      const page = await app.firstWindow({ timeout: 60000 });
      assert.equal(await app.evaluate(() => process.versions.electron), require('./package.json').devDependencies.electron);
      await checkRenderer(app);
      console.log('Renderer copy passed.');
      await roundTrip(page);
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
  console.log('Synthetic round trip passed.');
}

if (require.main === module) {
  main().catch(() => {
    // Avoid printing Playwright diagnostics, session data or local paths.
    console.error('Windows x64 candidate check failed.');
    process.exitCode = 1;
  });
}
