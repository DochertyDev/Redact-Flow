"""
Startup script for the bundled RedactFlow backend.
This script is the entry point for the PyInstaller executable.
"""
import sys
import os
import logging
import re
import stat
from pathlib import Path

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)


def remove_legacy_log():
    """Remove only the old packaged backend's startup log identified by its banner."""
    executable = Path(sys.executable)
    if not getattr(sys, "frozen", False) or executable.stem.lower() != "redactflow-backend":
        return

    path = executable.with_name("startup.log")
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            return
        # Read only the two fixed startup banner lines, never request records.
        prefix = rb"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3} - __main__ - INFO - "
        with path.open("rb", buffering=0) as stream:
            if not os.path.samestat(info, os.fstat(stream.fileno())):
                return
            if not re.fullmatch(prefix + rb"={60}\r?\n", stream.readline(128)):
                return
            if not re.fullmatch(prefix + rb"RedactFlow Backend Starting\r?\n", stream.readline(128)):
                return
        if os.path.samestat(info, path.lstat()):
            path.unlink()
    except FileNotFoundError:
        pass
    except OSError:
        logger.warning("Could not remove legacy backend log.")


remove_legacy_log()
logger.info("=" * 60)
logger.info("RedactFlow Backend Starting")
logger.info("=" * 60)
logger.info(f"Python version: {sys.version}")
logger.info(f"Frozen: {getattr(sys, 'frozen', False)}")

# When running as a PyInstaller bundle, we need to set up the Python path
if getattr(sys, 'frozen', False):
    # Running in a PyInstaller bundle
    bundle_dir = sys._MEIPASS
    # Add the bundle directory to the Python path
    sys.path.insert(0, bundle_dir)
    # Set environment variable to help with resource loading
    os.environ['PYINSTALLER_BUNDLE'] = '1'
    logger.info("PyInstaller bundle detected and configured")

# Import uvicorn
logger.info("Importing uvicorn...")
try:
    import uvicorn
    logger.info("✓ uvicorn imported successfully")
except Exception:
    logger.error("✗ Failed to import uvicorn")
    sys.exit(1)

# Import the FastAPI app
logger.info("Importing FastAPI app...")
try:
    from app.main import app
    logger.info("✓ FastAPI app imported successfully")
except Exception:
    logger.error("✗ Failed to import app")
    sys.exit(1)


def main():
    import secrets
    import socket

    from starlette.middleware.cors import CORSMiddleware
    from starlette.responses import Response

    # Only this desktop entry point accepts the file renderer's opaque origin.
    # Never rely on Origin alone to identify the renderer.
    token = secrets.token_hex(32).encode("ascii")

    async def authenticated(scope, receive, send):
        if scope["type"] == "http":
            supplied = dict(scope["headers"]).get(b"x-redactflow-session", b"")
            if not secrets.compare_digest(supplied, token):
                return await Response(status_code=403)(scope, receive, send)
        await app(scope, receive, send)

    desktop = CORSMiddleware(
        authenticated,
        allow_origins=["null", "file://", "http://localhost:5173"],
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Content-Type", "X-RedactFlow-Session"],
    )

    class DesktopServer(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets=sockets)
            if self.started:
                # stdout is a private pipe to Electron. Logging stays on stderr.
                print(f"RF1 {listener.getsockname()[1]} {token.decode('ascii')}", flush=True)

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        if os.name == "nt":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind(("127.0.0.1", 0))
        config = uvicorn.Config(desktop, access_log=False, lifespan="on", ws="none")
        DesktopServer(config).run(sockets=[listener])


if __name__ == "__main__":
    try:
        logger.info("Calling main()")
        main()
    except Exception:
        logger.error("Unhandled exception in startup")
        sys.exit(1)
