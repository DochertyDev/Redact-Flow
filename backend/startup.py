"""
Startup script for the bundled RedactFlow backend.
This script is the entry point for the PyInstaller executable.
"""
import sys
import asyncio
import os
import logging
import re
import stat
from pathlib import Path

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


if __name__ == "__main__":
    # Desktop is pipe-only. Web development still launches app.main:app.
    logging.disable(logging.CRITICAL)
    try:
        remove_legacy_log()
        if not getattr(sys, "frozen", False):
            sys.path.insert(0, str(Path(__file__).resolve().parent))
        from desktop_worker import serve
        asyncio.run(serve())
    except Exception:
        # Never include a traceback, input, IDs or protocol bytes in logs.
        sys.exit(1)
