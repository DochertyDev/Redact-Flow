# Exercise the same private startup channel as Electron. Requires Node 24.
$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
    node ../desktop/freshness.js
    if ($LASTEXITCODE -ne 0) { throw "Unverified backend." }
    @'
const { spawn } = require('node:child_process');
const { launchBackend } = require('../desktop/backend');
const child = spawn('./dist/redactflow-backend/redactflow-backend.exe', [], {
  stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
});
const backend = launchBackend(child);
backend.ready.then(ready => {
  if (!ready) throw new Error();
  console.log('Packaged backend health check passed.');
}).catch(() => {
  console.error('Packaged backend health check failed.');
  process.exitCode = 1;
}).finally(backend.stop);
'@ | node -
    if ($LASTEXITCODE -ne 0) { throw "Backend test failed." }
} finally {
    Pop-Location
}
