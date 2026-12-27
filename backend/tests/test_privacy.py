import logging
import runpy
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app

MARKER = "syntheticcanary"
EMAIL = MARKER + "@example.com"


def issue(client, review):
    ref = {"token_map_id": review["token_map_id"]}
    result = client.post("/api/exports", json={**ref, "revision": review["revision"]})
    assert result.status_code == 200
    data = result.json()
    return {**ref, "namespace": data["namespace"], "text": data["payload"]}


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as client:
        yield client


def test_private_round_trip(client, caplog):
    caplog.set_level(logging.DEBUG)
    text = f"{MARKER} {EMAIL}"
    response = client.post("/api/sanitize", json={
        "text": text, "presidio_config": {"entities": ["EMAIL_ADDRESS", MARKER]},
    })
    assert response.status_code == 200
    data = response.json()
    assert data["tokens"][0]["original_value"] == EMAIL
    ref = {"token_map_id": data["token_map_id"]}
    restored = client.post("/api/detokenize", json=issue(client, data))
    assert restored.json()["detokenized_text"] == text
    manual = {**ref, "text_to_tokenize": MARKER, "entity_type": MARKER,
              "start": 0, "end": len(MARKER)}
    assert client.post("/api/tokens/manual", json=manual).status_code == 200
    overlap = client.post("/api/tokens/manual", json=manual)
    assert overlap.status_code == 400
    assert MARKER not in overlap.text
    update = {"token": MARKER, "entity_type": MARKER, "original_value": EMAIL}
    for operation, body in [("update", {"updates": [update]}), ("revert", {"token": MARKER})]:
        rejected = client.post("/api/tokens/" + operation, json={**ref, **body})
        assert rejected.status_code == 409
        assert MARKER not in rejected.text
    assert "Sanitization complete" in caplog.text
    assert MARKER not in caplog.text
    assert "[EMAIL_ADDRESS_1]" not in caplog.text
    assert data["token_map_id"] not in caplog.text


@pytest.mark.parametrize("method,path,body,status", [
    ("post", "/api/sanitize", {"text": [MARKER]}, 422),
    ("get", "/" + MARKER, None, 404),
    ("post", "/api/sanitize", {"text": EMAIL}, 500),
])
def test_private_errors(client, caplog, monkeypatch, method, path, body, status):
    def fail(**kwargs):
        raise RuntimeError(MARKER)

    monkeypatch.setattr(app.state.presidio_service, "anonymize_text", fail)
    response = client.request(method, path, json=body)
    assert response.status_code == status
    assert MARKER not in response.text + caplog.text


def test_unhandled_error_stays_inside_app(client, caplog, monkeypatch):
    monkeypatch.delattr(app.state, "presidio_service")
    response = client.post("/api/sanitize?" + MARKER, json={"text": EMAIL})
    assert response.status_code == 500
    assert MARKER not in response.text + caplog.text
    assert not any(record.exc_info for record in caplog.records)


@pytest.mark.parametrize("kind", ["legacy", "unrelated", "symlink", "absent", "hardlink", "source"])
def test_packaged_startup(tmp_path, monkeypatch, kind):
    import uvicorn

    monkeypatch.setattr(sys, "executable", str(tmp_path / "redactflow-backend.exe"))
    monkeypatch.setattr(sys, "frozen", kind != "source", raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    monkeypatch.setattr(sys, "path", sys.path.copy())
    monkeypatch.setenv("PYINSTALLER_BUNDLE", "1")
    legacy = tmp_path / "startup.log"
    neighbor = tmp_path / "other.log"
    header = "2025-01-01 12:00:00,000 - __main__ - INFO - "
    content = header + "=" * 60 + "\n" + header + "RedactFlow Backend Starting\n" + MARKER
    neighbor.write_text(content)
    if kind in ("legacy", "source"):
        legacy.write_text(content)
    elif kind == "unrelated":
        legacy.write_text(MARKER)
    elif kind == "symlink":
        legacy.symlink_to(neighbor)
    elif kind == "hardlink":
        legacy.hardlink_to(neighbor)
    calls = []
    def record(server, sockets):
        assert server.config.access_log is False
        calls.append(sockets[0].getsockname())

    monkeypatch.setattr(uvicorn.Server, "run", record)
    script = tmp_path / "startup.py"
    script.write_bytes((Path(__file__).parents[1] / "startup.py").read_bytes())
    runpy.run_path(str(script), run_name="__main__")
    assert neighbor.read_text() == content
    if kind == "unrelated":
        assert legacy.read_text() == MARKER
    elif kind == "symlink":
        assert legacy.is_symlink()
    elif kind in ("hardlink", "source"):
        assert legacy.read_text() == content
    else:
        assert not legacy.exists()
    assert calls[0][0] == "127.0.0.1" and calls[0][1] > 0
    assert not (tmp_path / "backend.port").exists()


def test_analyzer_failure_does_not_return_original(client, caplog, monkeypatch):
    def fail(**kwargs):
        raise RuntimeError(MARKER)

    monkeypatch.setattr(app.state.presidio_service.analyzer, "analyze", fail)
    response = client.post("/api/sanitize", json={"text": EMAIL})
    assert response.status_code == 500
    assert response.json()["code"] == "SANITIZATION_ERROR"
    assert MARKER not in response.text + caplog.text


def test_lifespan_failure_hides_exception(monkeypatch):
    def fail(**kwargs):
        raise RuntimeError(MARKER)

    monkeypatch.setattr("app.main.PresidioService", fail)
    with pytest.raises(RuntimeError) as error:
        with TestClient(app):
            pytest.fail("Startup should have failed")
    assert MARKER not in str(error.value)
    assert error.value.__suppress_context__


def test_analysis_limit_and_zero_findings(client, monkeypatch):
    lengths = []

    def detect(text, **kwargs):
        lengths.append(len(text))
        return []

    monkeypatch.setattr(app.state.presidio_service.analyzer, "analyze", detect)
    text = "a" * 999_999 + "🙂"
    result = client.post("/api/sanitize", json={"text": text})
    assert result.status_code == 200
    assert result.json()["tokens"] == []
    assert result.json()["sanitized_text"] == text
    assert result.json()["token_map_id"]

    rejected = client.post("/api/sanitize", json={"text": text + "x"})
    assert rejected.status_code == 422
    assert rejected.json()["code"] == "INVALID_REQUEST"
    assert lengths == [1_000_000]


def test_empty_mapping_is_not_an_expired_session(client):
    result = client.post("/api/sanitize", json={"text": "hello there"}).json()
    assert result["tokens"] == []
    restored = client.post("/api/detokenize", json={
        **issue(client, result), "text": "hello again",
    })
    assert restored.status_code == 200
    assert restored.json()["detokenized_text"] == "hello again"


@pytest.mark.parametrize("results", [{}, "", (), [object()]])
def test_malformed_detector_output_fails_closed(client, monkeypatch, results):
    monkeypatch.setattr(app.state.presidio_service.analyzer, "analyze", lambda **kwargs: results)
    maps = app.state.token_map_service.token_maps
    before = set(maps)
    response = client.post("/api/sanitize", json={"text": EMAIL})
    assert response.status_code == 500
    assert response.json()["code"] == "SANITIZATION_ERROR"
    assert set(maps) == before


@pytest.mark.parametrize("operation", ["manual", "revert"])
def test_expiry_between_read_and_save(client, monkeypatch, operation):
    result = client.post("/api/sanitize", json={"text": "sample " + EMAIL}).json()
    service = app.state.token_map_service
    save = service.update_token_map_entry_after_manual_tokenization

    def expire_then_save(**kwargs):
        entry = service.get_token_map_entry(kwargs["token_map_id"])
        assert entry is not None
        entry.expires_at = 0
        return save(**kwargs)

    monkeypatch.setattr(service, "update_token_map_entry_after_manual_tokenization", expire_then_save)
    edit = ({"start": 0, "end": 6, "text_to_tokenize": "sample", "entity_type": "ID"}
            if operation == "manual" else {"token": result["tokens"][0]["token"]})
    response = client.post("/api/tokens/" + operation, json={
        "token_map_id": result["token_map_id"], **edit,
    })
    assert response.status_code == 404
    assert response.json() == {
        "code": "TOKEN_MAP_NOT_FOUND", "message": "Token map not found or expired.", "details": None,
    }
