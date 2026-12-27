"""Exercise the built backend without depending on a desktop handoff protocol."""
import os
from pathlib import Path
import subprocess
import tempfile
import time


def check_frozen():
    name = "redactflow-backend"
    bundle = Path(__file__).resolve().parent / "dist" / name
    executable = bundle / (name + ".exe" if os.name == "nt" else name)
    internal = bundle / "_internal"
    for resource in ("LICENSE", "tldextract/.tld_set_snapshot",
                     "en_core_web_lg/*/LICENSE", "en_core_web_lg/*/LICENSES_SOURCES"):
        if not any(path.is_file() for path in internal.glob(resource)):
            raise SystemExit(f"Missing frozen resource: {resource}")

    with tempfile.TemporaryDirectory() as directory:
        log = Path(directory) / "startup.stderr"
        # stdout is reserved for Electron. Never print or persist that pipe.
        with log.open("wb") as stderr, subprocess.Popen(
            [executable], cwd=directory, stdout=subprocess.DEVNULL, stderr=stderr,
        ) as child:
            try:
                deadline = time.monotonic() + 90
                while time.monotonic() < deadline and child.poll() is None:
                    # FastAPI's lifespan initializes Presidio and warms up the model.
                    if b"Application startup complete." in log.read_bytes():
                        print("Frozen backend completed model warm-up.")
                        return
                    time.sleep(0.25)
                raise SystemExit("Frozen backend failed to start within 90 seconds.")
            finally:
                child.kill()


if __name__ == "__main__":
    check_frozen()
