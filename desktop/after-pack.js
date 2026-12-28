const fs = require('node:fs');
const path = require('node:path');
const beforePack = require('./freshness');

// ASAR headers store individual name components. Construct the same native
// relative names used by readdir and extractFile without normalizing aliases.
function inventory(node, prefix = 'renderer') {
  if (!node?.files || node.link) throw new Error('Invalid renderer inventory.');
  const files = [];
  for (const [name, entry] of Object.entries(node.files)) {
    if (!name || /[\\/:]/.test(name) || /[. ]$/.test(name) || 'link' in entry) {
      throw new Error('Invalid renderer inventory.');
    }
    const file = path.join(prefix, name);
    if (entry.files) files.push(...inventory(entry, file));
    else files.push(file);
  }
  return files;
}

module.exports = function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const resources = path.join(context.appOutDir, 'resources');
  beforePack.verify(path.join(resources, 'backend'));
  beforePack(context);

  // Check the actual archive before an installer can be assembled.
  const asar = require('@electron/asar');
  const archive = path.join(resources, 'app.asar');
  const files = fs.readdirSync(path.join(__dirname, 'renderer'), { recursive: true })
    .map(name => path.join('renderer', name))
    .filter(name => fs.statSync(path.join(__dirname, name)).isFile());
  asar.uncache(archive);
  const archived = inventory(asar.getRawHeader(archive).header.files.renderer).sort();
  files.sort();
  if (files.length !== archived.length || files.some((name, i) => name !== archived[i])) {
    throw new Error('Packaged renderer inventory differs from the verified build.');
  }
  for (const file of [...beforePack.shell, ...files]) {
    if (!asar.extractFile(archive, file).equals(fs.readFileSync(path.join(__dirname, file)))) {
      throw new Error('Packaged desktop files differ from the verified build.');
    }
  }
};
