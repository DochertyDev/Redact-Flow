# Run with the activated build environment documented in README.md.
$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
    node ../desktop/freshness.js freeze
    if ($LASTEXITCODE -ne 0) { throw "Backend freeze or verification failed." }
} finally {
    Pop-Location
}
