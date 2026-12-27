# Exercise the same private startup channel as Electron. Requires Node 24.
$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
    @'
const { spawn } = require('node:child_process');
const { launchBackend } = require('../desktop/backend');
const child = spawn('./dist/redactflow-backend/redactflow-backend.exe', [], {
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
});
child.stderr.resume();
const backend = launchBackend(child);
backend.ready.then(async () => {
  const { port, token } = backend.current();
  const url = `http://127.0.0.1:${port}/api/health`;
  const options = { redirect: 'error', signal: AbortSignal.timeout(5000) };
  if ((await fetch(url, options)).status !== 403) throw new Error();
  const response = await fetch(url, {
    ...options, headers: { 'X-RedactFlow-Session': token }
  });
  if (!response.ok || (await response.json()).status !== 'healthy') throw new Error();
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
