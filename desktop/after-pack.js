const fs = require('node:fs');
const path = require('node:path');
const beforePack = require('./freshness');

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
  for (const file of [...beforePack.shell, ...files]) {
    if (!asar.extractFile(archive, file).equals(fs.readFileSync(path.join(__dirname, file)))) {
      throw new Error('Packaged desktop files differ from the verified build.');
    }
  }
};
