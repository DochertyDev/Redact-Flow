"""Exercise the built backend over its private desktop channel."""
import os
from pathlib import Path
import subprocess
import tempfile
import json
import secrets
import struct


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
        check_channel([executable], directory)


def check_channel(command, directory):
    # Closing stdin after the probe must also end the worker.
    epoch = secrets.token_hex(16)
    probe = ["RF2", epoch, 1, "health"]
    body = json.dumps([*probe, {}]).encode()
    try:
        result = subprocess.run(command, cwd=directory, timeout=90, check=True,
                                input=struct.pack(">I", len(body)) + body,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        raw = result.stdout
        if (struct.unpack(">I", raw[:4])[0] != len(raw) - 4 or
                json.loads(raw[4:]) != [*probe, 200, {"status": "healthy"}]):
            raise ValueError
    except (OSError, ValueError, struct.error, subprocess.SubprocessError):
        raise SystemExit("Desktop worker health check failed.") from None
    print("Desktop worker completed model warm-up and closed on EOF.")


if __name__ == "__main__":
    check_frozen()
