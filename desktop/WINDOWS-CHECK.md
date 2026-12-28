# Private Windows x64 smoke check

Use a disposable Windows x64 builder with a desktop session, PowerShell 7.4+,
Git, x64 CPython 3.11.14 and x64 Node 24.22.3 on PATH. Start at the root of
a fresh checkout of the reviewed commit. Use a short path, no credentials,
signing keys, debug logging or real data. The build replaces tracked renderer
files. Dependency installation and Builder downloads need network access.
This builds an unsigned directory only. No workflow or upload is required.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (git status --porcelain --ignored) { throw 'Use a fresh checkout' }
git rev-parse HEAD
python -c "import sys, struct; assert sys.version_info[:3] == (3,11,14) and struct.calcsize('P') == 8"
node -e "if(process.version !== 'v24.22.3' || process.arch !== 'x64' || process.platform !== 'win32') process.exit(1)"
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
python -m venv backend\venv
. .\backend\venv\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt -r backend\requirements-build.txt
python -m pip check
npm.cmd ci --prefix frontend --no-audit --no-fund
npm.cmd ci --prefix desktop --no-audit --no-fund
.\backend\build-backend.ps1
.\backend\test-backend.ps1
npm.cmd run pack --prefix desktop -- --win --x64 --publish never
Get-FileHash desktop\dist\win-unpacked\resources\app.asar, backend\dist\redactflow-backend\redactflow-backend.exe
```

Stop on failure. For the disconnected smoke, isolate the disposable machine
externally before the next command, preserving loopback. Avoid disconnecting a
remote runner from its controller. A connected run counts only as functional
coverage. Use a fresh VM snapshot for cold-launch testing.

```powershell
node desktop\check-windows.js
```

The freeze checks the pinned model wheel origin and hash, model and project
notices, suffix snapshot and warm-up. The RF2 health probe checks the private
handoff and shutdown on EOF. The smoke rechecks the worker receipt, source
inputs and archived files before launch. It then
runs win-unpacked with the frontend's locked Playwright and a temporary
profile, checks Electron's version and compares Vite output with packaged
files including Inter and both notices. It imports synthetic TXT, masks one
email, prepares an export and restores that payload in memory. No clipboard,
download or mock backend is needed. Keep only build identifiers and counts.

## Evidence still needed

- Compare complete unsigned payloads from two clean builds. The two hashes
  above identify selected files only. npm locks cover package tarballs.
  Python inputs lack complete hash locks and Electron and Builder fetch
  additional binaries. Verify these independently and review redistribution
  rights and notices for the entire dependency and model inventory, including
  Electron and Chromium. No SBOM, provenance or signature is established.
- Playwright uses debugging connections. Repeat without instrumentation on a
  clean standard-user VM with observable networking, attributing attempts and
  listeners to the app and children. Offline success cannot show zero attempts.
  The RF2 worker uses stdio. Verify zero listeners in the installed app.
  Check disposal, interruption, expiry, restart and missing assets separately.
- This leaves NSIS untested. For a future separately authorized installer test,
  replace the pack line with
  `npm.cmd run dist:win --prefix desktop -- --x64 --publish never`.
  Verify standard-user installation, first launch without developer tools,
  synthetic round trip, upgrades, interruption, rollback and uninstall on
  clean Windows. Never treat the unpacked check as release approval.
