"""A fresh interpreter avoids inheriting the desktop hook from pytest collection."""
import os
from pathlib import Path
import shutil
import subprocess
import sys


def test_cold_web_scan_uses_only_bundled_suffixes(tmp_path):
    # Mirror Docker's app-only source layout, excluding the desktop startup hook.
    source = Path(__file__).resolve()
    shutil.copytree(source.parents[1] / "app", tmp_path / "app",
                    ignore=shutil.ignore_patterns("__pycache__"))
    cache = tmp_path / "suffixes"
    subprocess.run(
        [sys.executable, "-B", str(source)],
        cwd=tmp_path,
        env={**os.environ, "PYTHONPATH": str(tmp_path), "TLDEXTRACT_CACHE": str(cache),
             "LOG_LEVEL": "CRITICAL"},
        check=True,
        timeout=120,
    )
    assert not cache.exists()


def check_web_scan():
    # A successful scan alone misses a failed fetch followed by snapshot fallback.
    attempts = []

    def deny_network(event, args):
        if event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr",
                     "socket.getnameinfo", "socket.connect", "socket.sendto", "socket.sendmsg"):
            attempts.append(event)
            raise OSError("network disabled for test")

    sys.addaudithook(deny_network)

    from app.main import app
    from fastapi.testclient import TestClient

    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200
        for text, entity, expected in [
            ("https://example.com/path", "URL", [(0, 24)]),
            ("demo@example.com", "EMAIL_ADDRESS", [(0, 16)]),
            ("demo@example.co.uk", "EMAIL_ADDRESS", [(0, 18)]),
            ("demo@example.invalid", "EMAIL_ADDRESS", []),
        ]:
            response = client.post("/api/sanitize", json={"text": text})
            assert response.status_code == 200
            tokens = response.json()["tokens"]
            assert [(t["start"], t["end"]) for t in tokens if t["entity_type"] == entity] == expected
            if entity == "URL":
                assert all(t["entity_type"] != "EMAIL_ADDRESS" for t in tokens)
    assert not attempts, attempts


if __name__ == "__main__":
    check_web_scan()
