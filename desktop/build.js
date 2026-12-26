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

// Step 1: Build the frontend
console.log('\n=== Step 1: Building Frontend ===');

try {
  console.log('Running: npm run build in frontend directory...');
  execSync('npm run build', {
    cwd: path.join(__dirname, '..', 'frontend'),
    stdio: 'inherit'
  });
  console.log('✓ Frontend build complete');
} catch (error) {
  console.error('✗ Frontend build failed:', error.message);
  process.exit(1);
}

// Step 2: Copy frontend build to desktop/renderer
console.log('\n=== Step 2: Copying Frontend Build ===');
const frontendDistPath = path.join(__dirname, '..', 'frontend', 'dist');
const desktopRendererPath = path.join(__dirname, 'renderer');

if (!fs.statSync(path.join(frontendDistPath, 'index.html'), { throwIfNoEntry: false })?.isFile()) {
  console.error('Frontend build did not produce dist/index.html');
  process.exit(1);
}

// Remove old renderer directory if it exists
if (fs.existsSync(desktopRendererPath)) {
  console.log('Removing old renderer directory...');
  fs.rmSync(desktopRendererPath, { recursive: true, force: true });
}

// Copy frontend dist to desktop/renderer
console.log('Copying frontend build to desktop/renderer...');
fs.cpSync(frontendDistPath, desktopRendererPath, { recursive: true });
console.log('✓ Frontend copied to renderer directory');
