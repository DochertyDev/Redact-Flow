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
    """
    Main entry point for the backend server.
    """
    logger.info("Starting main() function")
    
    # Get configuration from environment variables with defaults
    host = os.environ.get('REDACTFLOW_HOST', '127.0.0.1')
    port = int(os.environ.get('REDACTFLOW_PORT', '8000'))
    
    logger.info(f"Configuration: host={host}, port={port}")
    
    # Check if port is available, if not, try the next one
    import socket
    def is_port_available(port):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind((host, port))
                return True
            except OSError:
                return False
    
    # Find an available port starting from the default
    original_port = port
    max_attempts = 10
    for attempt in range(max_attempts):
        if is_port_available(port):
            logger.info(f"Port {port} is available")
            break
        logger.warning(f"Port {port} is in use, trying {port + 1}")
        port += 1
    else:
        logger.error(f"Could not find an available port after {max_attempts} attempts starting from {original_port}")
        sys.exit(1)
    
    # Write the actual port to a file so Electron can read it
    port_file = os.path.join(os.path.dirname(sys.executable), 'backend.port')
    try:
        with open(port_file, 'w') as f:
            f.write(str(port))
    except Exception:
        logger.warning("Could not write port file")
    
    logger.info(f"Starting uvicorn server on {host}:{port}")
    
    # Run the uvicorn server
    try:
        uvicorn.run(
            app,
            host=host,
            port=port,
            log_level="info",
            access_log=False,
        )
    except Exception:
        logger.error("Error running uvicorn")
        sys.exit(1)

if __name__ == "__main__":
    try:
        logger.info("Calling main()")
        main()
    except Exception:
        logger.error("Unhandled exception in startup")
        sys.exit(1)
