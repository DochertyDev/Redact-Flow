const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

console.log('Building RedactFlow Desktop...');

// Check the separate Windows build before replacing any renderer files.
const backendExePath = path.join(__dirname, '..', 'backend', 'dist', 'redactflow-backend', 'redactflow-backend.exe');
if (!fs.statSync(backendExePath, { throwIfNoEntry: false })?.isFile()) {
  console.error('Missing Windows backend executable:', backendExePath);
  console.error('A complete backend build is required. See "Building the Desktop Installer" in README.md.');
  process.exit(1);
}

const { begin, stage } = require('./freshness');
let worker;
try {
  worker = begin();
} catch {
  console.error('Unverified Windows worker. Rebuild from a clean checkout.');
  process.exit(1);
}

// Step 1: Build the frontend
console.log('\n=== Step 1: Building Frontend ===');

const frontendPath = path.join(__dirname, '..', 'frontend');
const frontendDistPath = path.join(frontendPath, 'dist');
try {
  // A successful no-op must not reuse output from a previous build.
  fs.rmSync(frontendDistPath, { recursive: true, force: true });
  console.log('Running: npm run build in frontend directory...');
  execSync('npm run build', {
    cwd: frontendPath,
    stdio: 'inherit'
  });
  console.log('✓ Frontend build complete');
} catch (error) {
  console.error('✗ Frontend build failed:', error.message);
  process.exit(1);
}

// Step 2: Copy frontend build to desktop/renderer
console.log('\n=== Step 2: Copying Frontend Build ===');
const desktopRendererPath = path.join(__dirname, 'renderer');

if (!fs.statSync(path.join(frontendDistPath, 'index.html'), { throwIfNoEntry: false })?.isFile()) {
  console.error('Frontend build did not produce dist/index.html');
  process.exit(1);
}

// Copy beside renderer so a failed copy cannot expose a partial build.
// Replacing a non-empty directory requires a separate removal on Windows.
const staging = fs.mkdtempSync(path.join(__dirname, 'renderer-stage-'));
try {
  fs.cpSync(frontendDistPath, staging, { recursive: true });
  fs.rmSync(desktopRendererPath, { recursive: true, force: true });
  fs.renameSync(staging, desktopRendererPath);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
stage(worker);
console.log('✓ Frontend copied to renderer directory');
