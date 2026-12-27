# Run with the activated build environment documented in README.md.
$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
    python -m PyInstaller --clean --noconfirm backend.spec
    if ($LASTEXITCODE -ne 0) { throw "Backend freeze failed." }
    python check_frozen.py
    if ($LASTEXITCODE -ne 0) { throw "Frozen backend check failed." }
} finally {
    Pop-Location
}
