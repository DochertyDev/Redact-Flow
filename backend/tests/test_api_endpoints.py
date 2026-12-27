from presidio_analyzer import RecognizerResult
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.main import app
from uuid import UUID


def issue(client, review):
    ref = {"token_map_id": review["token_map_id"]}
    result = client.post("/api/exports", json={**ref, "revision": review["revision"]})
    assert result.status_code == 200
    data = result.json()
    return {**ref, "namespace": data["namespace"], "text": data["payload"]}


@pytest.fixture(scope="module")
def client():
    # Ensure the app is properly initialized for testing
    test_app = app
    with TestClient(test_app) as c:
        yield c

def test_health_check(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "healthy"
    assert "presidio_analyzer" in response.json()
    assert "token_map_service" in response.json()

def test_sanitize_text(client):
    text = "My name is John Doe and my email is john.doe@example.com."
    response = client.post(
        "/api/sanitize",
        json={
            "text": text,
            "presidio_config": {"entities": ["PERSON", "EMAIL_ADDRESS"]}
        }
    )
    assert response.status_code == 200
    data = response.json()
    assert "sanitized_text" in data
    assert "token_map_id" in data
    assert "tokens" in data
    assert "[PERSON_1]" in data["sanitized_text"]
    assert "[EMAIL_ADDRESS_1]" in data["sanitized_text"]
    assert len(data["tokens"]) == 2
    assert UUID(data["token_map_id"])

def test_detokenize_text(client):
    # First, sanitize a text to get a token_map_id
    text = "My name is Jane Doe."
    sanitize_response = client.post(
        "/api/sanitize",
        json={
            "text": text,
            "presidio_config": {"entities": ["PERSON"]}
        }
    )
    assert sanitize_response.status_code == 200
    sanitize_data = sanitize_response.json()

    # Now, detokenize the sanitized text
    detokenize_response = client.post(
        "/api/detokenize",
        json=issue(client, sanitize_data)
    )
    assert detokenize_response.status_code == 200
    detokenize_data = detokenize_response.json()
    assert "detokenized_text" in detokenize_data
    assert detokenize_data["detokenized_text"] == text

def test_detokenize_text_invalid_token_map_id(client):
    response = client.post(
        "/api/detokenize",
        json={
            "token_map_id": "00000000-0000-0000-0000-000000000000",
            "namespace": "a" * 32, "text": "Some text with [PERSON_1]"
        }
    )
    assert response.status_code == 404
    assert response.json()["code"] == "TOKEN_MAP_NOT_FOUND"

def test_update_token_map(client):
    # First, sanitize a text to get a token_map_id
    text = "My name is John Doe."
    sanitize_response = client.post(
        "/api/sanitize",
        json={
            "text": text,
            "presidio_config": {"entities": ["PERSON"]}
        }
    )
    assert sanitize_response.status_code == 200
    sanitize_data = sanitize_response.json()
    token_map_id = sanitize_data["token_map_id"]

    confirmation = client.post("/api/tokens/update", json={
        "token_map_id": token_map_id,
        "updates": [{"token": "[PERSON_1]", "original_value": "John Doe", "entity_type": "PERSON"}],
    })
    assert confirmation.status_code == 200
    assert confirmation.json() == {"message": "Token mappings confirmed."}

    # A change to that same binding must fail.
    update_response = client.post(
        "/api/tokens/update",
        json={
            "token_map_id": token_map_id,
            "updates": [
                {"token": "[PERSON_1]", "original_value": "Jane Smith", "entity_type": "PERSON"}
            ]
        }
    )
    assert update_response.status_code == 409
    assert update_response.json()["code"] == "TOKEN_EDIT_CONFLICT"
    assert "Jane Smith" not in update_response.text

    # The legacy correction path cannot rebind a previously exported token.
    detokenize_response = client.post(
        "/api/detokenize",
        json=issue(client, sanitize_data)
    )
    assert detokenize_response.status_code == 200
    detokenize_data = detokenize_response.json()
    assert detokenize_data["detokenized_text"] == text

def test_delete_token_map(client):
    # First, sanitize a text to get a token_map_id
    text = "Some text to be deleted."
    sanitize_response = client.post(
        "/api/sanitize",
        json={
            "text": text,
            "presidio_config": {"entities": ["PERSON"]}
        }
    )
    assert sanitize_response.status_code == 200
    sanitize_data = sanitize_response.json()
    token_map_id = sanitize_data["token_map_id"]

    # Delete the token map
    delete_response = client.delete(f"/api/tokens/{token_map_id}")
    assert delete_response.status_code == 200
    assert delete_response.json()["message"] == "Token map deleted successfully."

    # Try to retrieve it, should fail
    response = client.post(
        "/api/detokenize",
        json={
            "token_map_id": token_map_id,
            "namespace": "a" * 32, "text": "Some text with [PERSON_1]"
        }
    )
    assert response.status_code == 404
    assert response.json()["code"] == "TOKEN_MAP_NOT_FOUND"


@pytest.mark.parametrize("label", ["SSN: ", "Social Security Number is "])
def test_sanitize_labelled_ssn_round_trip(client, label):
    # Presidio deliberately excludes this synthetic sequence from valid SSNs.
    value = "123-45-6789"
    text = f"{label}{value}."
    response = client.post("/api/sanitize", json={"text": text})
    assert response.status_code == 200
    data = response.json()
    assert data["sanitized_text"] == f"{label}[US_SSN_1]."
    token, = data["tokens"]
    assert token["entity_type"] == "US_SSN"
    assert token["token"] == "[US_SSN_1]"
    assert text[token["start"]:token["end"]] == token["original_value"] == value

    restored = client.post("/api/detokenize", json=issue(client, data))
    assert restored.status_code == 200
    assert restored.json()["detokenized_text"] == text


@pytest.mark.parametrize("text", [
    "Order: 123-45-6789",
    "SSN: 123-45-67890",
    "SSN: 123-45-678",
    "Order SSNish: 123-45-6789",
])
def test_ssn_fallback_requires_label_and_complete_shape(client, text):
    response = client.post("/api/sanitize", json={
        "text": text, "presidio_config": {"entities": ["US_SSN"]},
    })
    assert response.status_code == 200
    assert response.json()["sanitized_text"] == text
    assert response.json()["tokens"] == []


def test_overlapping_detections_round_trip(client, monkeypatch):
    text = "<abcdefg>|<abcdefg>"
    spans = [
        RecognizerResult("A", 1, 5, .5),
        RecognizerResult("B", 4, 8, .9),
        RecognizerResult("B", 11, 18, .9),
        RecognizerResult("B", 11, 18, .9),
    ]
    monkeypatch.setattr(app.state.presidio_service.analyzer, "analyze", lambda **kwargs: spans)
    response = client.post("/api/sanitize", json={"text": text})
    assert response.status_code == 200
    data = response.json()
    assert data["sanitized_text"] == "<[B_1]>|<[B_1]>"
    assert [(t["start"], t["end"]) for t in data["tokens"]] == [(1, 8), (11, 18)]

    restored = client.post("/api/detokenize", json=issue(client, data))
    assert restored.status_code == 200
    assert restored.json()["detokenized_text"] == text


def test_labelled_ssn_overlapping_earlier_span(client, monkeypatch):
    text = "Test SSN: 123-45-6789."
    analyzer = app.state.presidio_service.analyzer
    analyze = analyzer.analyze

    def with_earlier_span(**kwargs):
        # Keep the real labelled SSN detection and overlap its first three digits.
        earlier = RecognizerResult("OTHER", text.index("SSN"), text.index("-"), 0.2)
        return [earlier, *analyze(**kwargs)]

    monkeypatch.setattr(analyzer, "analyze", with_earlier_span)
    response = client.post("/api/sanitize", json={
        "text": text, "presidio_config": {"entities": ["US_SSN"]},
    })
    assert response.status_code == 200
    data = response.json()
    assert data["sanitized_text"] == "Test [US_SSN_1]."
    token, = data["tokens"]
    assert (token["start"], token["end"]) == (text.index("SSN"), text.index("."))
    assert token["original_value"] == "SSN: 123-45-6789"


def test_unicode_offsets_and_restore(client):
    value = "A𐐀e\u0301🧭"
    email = "demo@example.com"
    text = f"🙂 {value} {email} x{value}🚀"
    response = client.post("/api/sanitize", json={
        "text": text, "presidio_config": {"entities": ["EMAIL_ADDRESS"]},
    })
    assert response.status_code == 200
    data = response.json()
    token, = data["tokens"]
    assert text[token["start"]:token["end"]] == email
    map_id = data["token_map_id"]
    start = text.rindex(value)
    response = client.post("/api/tokens/manual", json={
        "token_map_id": map_id, "entity_type": "ID", "text_to_tokenize": value,
        "start": start, "end": start + len(value),
    })
    assert response.status_code == 200
    manual = response.json()
    assert manual["sanitized_text"] == "🙂 [ID_1] [EMAIL_ADDRESS_1] x[ID_1]🚀"
    assert [text[t["start"]:t["end"]] for t in manual["tokens"]] == [value, email, value]
    restored = client.post("/api/detokenize", json=issue(client, manual))
    assert restored.json()["detokenized_text"] == text
    reverted = client.post("/api/tokens/revert", json={
        "token_map_id": map_id, "token": "[ID_1]",
    })
    assert reverted.json()["sanitized_text"] == data["sanitized_text"]
    assert reverted.json()["tokens"] == data["tokens"]


def test_invalid_manual_offsets_do_not_redact_another_occurrence(client):
    text = "🙂 ID ID"
    data = client.post("/api/sanitize", json={
        "text": text, "presidio_config": {"entities": ["EMAIL_ADDRESS"]},
    }).json()
    payload = {"token_map_id": data["token_map_id"], "entity_type": "ID", "text_to_tokenize": "ID"}
    for start, end in [(3, 5), (5, 8), (2, 2), (4, 2), (-1, 2), ("2", 4)]:
        response = client.post("/api/tokens/manual", json={**payload, "start": start, "end": end})
        assert response.status_code in (400, 422)
    valid = client.post("/api/tokens/manual", json={**payload, "start": 5, "end": 7})
    assert valid.json()["sanitized_text"] == "🙂 [ID_1] [ID_1]"


def test_selected_emoji_pair_takes_priority_over_earlier_repeat(client):
    data = client.post("/api/sanitize", json={
        "text": "🙂🙂🙂", "presidio_config": {"entities": ["EMAIL_ADDRESS"]},
    }).json()
    manual = client.post("/api/tokens/manual", json={
        "token_map_id": data["token_map_id"], "entity_type": "ID",
        "text_to_tokenize": "🙂🙂", "start": 1, "end": 3,
    })
    assert manual.json()["sanitized_text"] == "🙂[ID_1]"


def test_overlapping_unicode_spans_cover_the_union(client, monkeypatch):
    text = "🙂<a𐐀e\u0301🧭b>🚀"
    spans = [RecognizerResult("B", 4, 8, .9), RecognizerResult("A", 2, 6, .9)]
    monkeypatch.setattr(app.state.presidio_service.analyzer, "analyze", lambda **kwargs: spans)
    result = client.post("/api/sanitize", json={"text": text}).json()
    assert result["sanitized_text"] == "🙂<[A_1]>🚀"
    token, = result["tokens"]
    assert (token["start"], token["end"], token["original_value"]) == (2, 8, "a𐐀e\u0301🧭b")
    restored = client.post("/api/detokenize", json=issue(client, result))
    assert restored.json()["detokenized_text"] == text


@pytest.mark.parametrize("start,end", [(-1, 3), (2, 2), (3, 1), (1, 5)])
def test_invalid_detector_range_fails_before_union(client, monkeypatch, start, end):
    spans = [RecognizerResult("A", 0, 4, .9), RecognizerResult("B", start, end, .5)]
    monkeypatch.setattr(app.state.presidio_service.analyzer, "analyze", lambda **kwargs: spans)
    response = client.post("/api/sanitize", json={"text": "🙂abc"})
    assert response.status_code == 500
    assert response.json()["code"] == "SANITIZATION_ERROR"
    assert "🙂abc" not in response.text


def test_issued_tokens_survive_review_history(client, monkeypatch):
    text = "🙂 éve red red blue [ID_2] green"
    # Only the second 'red' was detected. Add the earlier one under another type.
    start = text.rindex("red")
    monkeypatch.setattr(app.state.presidio_service.analyzer, "analyze", lambda **_: [
        RecognizerResult("ID", start, start + 3, 0.9),
        RecognizerResult("OTHER", start + 1, start + 2, 0.8),
    ])
    scan = client.post("/api/sanitize", json={"text": text}).json()
    ref = {"token_map_id": scan["token_map_id"]}
    exports = []

    def check(review, expected):
        assert review["token_map_id"] == ref["token_map_id"]
        assert review["sanitized_text"] == expected
        exports.append(issue(client, review))
        for version in exports:
            restored = client.post("/api/detokenize", json=version)
            assert restored.status_code == 200
            assert restored.json()["detokenized_text"] == text

    def add(value, label="ID"):
        offset = text.index(value)
        response = client.post("/api/tokens/manual", json={
            **ref, "text_to_tokenize": value, "entity_type": label,
            "start": offset, "end": offset + len(value),
        })
        assert response.status_code == 200
        return response.json()

    def revert(token):
        response = client.post("/api/tokens/revert", json={**ref, "token": token})
        assert response.status_code == 200
        return response.json()

    check(scan, "🙂 éve red [ID_1] blue [ID_2] green")
    repeated = add("red", "OTHER")
    assert [t["entity_type"] for t in repeated["tokens"]] == ["OTHER", "ID"]
    check(repeated, "🙂 éve [ID_1] [ID_1] blue [ID_2] green")
    check(add("🙂 éve"), "[ID_3] [ID_1] [ID_1] blue [ID_2] green")
    check(revert("[ID_1]"), "[ID_3] red red blue [ID_2] green")
    check(revert("[ID_3]"), text)
    assert client.post("/api/tokens/revert", json={**ref, "token": "[ID_1]"}).status_code == 409
    check(add("blue"), "🙂 éve red red [ID_4] [ID_2] green")
    check(add("éve"), "🙂 [ID_5] red red [ID_4] [ID_2] green")
    check(add("red", "NEW"), "🙂 [ID_5] [ID_1] [ID_1] [ID_4] [ID_2] green")
    check(add("[ID_2] green"), "🙂 [ID_5] [ID_1] [ID_1] [ID_4] [ID_6]")
    assert client.delete("/api/tokens/" + ref["token_map_id"]).status_code == 200
    assert client.post("/api/detokenize", json=exports[0]).status_code == 404


def test_retirement_limit_leaves_live_review_intact(client, monkeypatch):
    scan = client.post("/api/sanitize", json={"text": "pilot@example.com"}).json()
    ref = {"token_map_id": scan["token_map_id"]}
    service = app.state.token_map_service
    snapshot = service.get_token_map_entry(UUID(ref["token_map_id"]))
    monkeypatch.setattr("app.services.tokenmap_service.MAX_RETIRED_CHARS", 1)
    response = client.post("/api/tokens/revert", json={**ref, "token": scan["tokens"][0]["token"]})
    assert response.status_code == 409
    assert "pilot" not in response.text
    assert service.get_token_map_entry(UUID(ref["token_map_id"])) is snapshot
    restored = client.post("/api/detokenize", json=issue(client, scan))
    assert restored.json()["detokenized_text"] == "pilot@example.com"


def test_export_selection_is_required_and_scoped(client):
    def scan(value):
        return client.post("/api/sanitize", json={"text": value}).json()

    a, b = scan("first@example.com"), scan("second@example.com")
    assert a["sanitized_text"] == b["sanitized_text"] == "[EMAIL_ADDRESS_1]"
    first, second = issue(client, a), issue(client, b)
    endpoint = "/api/detokenize"
    assert client.post(endpoint, json={"token_map_id": a["token_map_id"], "text": first["text"]}).status_code == 422
    assert client.post(endpoint, json={**first, "namespace": second["namespace"]}).status_code == 404
    for text in [second["text"], first["text"] + second["text"], first["text"] + "[EMAIL_ADDRESS_1]"]:
        response = client.post(endpoint, json={**first, "text": text})
        assert response.status_code == 409
        assert "detokenized_text" not in response.json()
        assert "example.com" not in response.text
    assert client.post(endpoint, json=second).json()["detokenized_text"] == "second@example.com"
    assert client.post(endpoint, json=first).json()["detokenized_text"] == "first@example.com"
    ref = {"token_map_id": a["token_map_id"]}
    assert client.post("/api/tokens/revert", json={**ref, "token": "[EMAIL_ADDRESS_1]"}).status_code == 200
    assert client.post("/api/exports", json={**ref, "revision": 1}).status_code == 409
    assert client.post(endpoint, json=first).json()["detokenized_text"] == "first@example.com"
    app.state.token_map_service.get_token_map_entry(UUID(a["token_map_id"])).expires_at = 0
    assert client.post(endpoint, json=first).status_code == 404


def test_retained_namespaces_are_scoped_read_only_and_expire(client):
    review = client.post("/api/sanitize", json={"text": "one@example.com"}).json()
    other = client.post("/api/sanitize", json={"text": "two@example.com"}).json()
    issue(client, other)
    endpoint = "/api/exports/retained"
    ref = {"token_map_id": review["token_map_id"]}
    entry = app.state.token_map_service.get_token_map_entry(UUID(ref["token_map_id"]))
    expiry = entry.expires_at
    assert client.post(endpoint, json=ref).json() == []
    first = issue(client, review)
    result = client.post("/api/exports", json={**ref, "revision": review["revision"]}).json()
    expected = [first["namespace"], result["namespace"]]
    assert result["retained"] == expected
    assert client.post(endpoint, json=ref).json() == expected
    assert entry.expires_at == expiry and len(entry.exports) == 2
    entry.expires_at = 0
    assert client.post(endpoint, json=ref).status_code == 404


# Fictional TEST bank and zero-filled numbers with computed check digits.
@pytest.mark.parametrize("value", ["GB05TEST00000000000000", "NL96 TEST 0000 0000 00"])
def test_iban_review_export_and_restore(client, value):
    text = f"note 🔎: {value}; {value}."
    response = client.post("/api/sanitize", json={"text": text})
    assert response.status_code == 200
    review = response.json()
    assert review["sanitized_text"] == "note 🔎: [IBAN_1]; [IBAN_1]."
    assert [
        (row["entity_type"], row["token"], row["start"], row["end"], row["original_value"])
        for row in review["tokens"]
    ] == [
        ("IBAN", "[IBAN_1]", start, start + len(value), value)
        for start in (text.index(value), text.rindex(value))
    ]

    export = issue(client, review)
    placeholder = f"[RF:{export['namespace']}:1]"
    assert export["text"] == f"note 🔎: {placeholder}; {placeholder}."
    restored = client.post("/api/detokenize", json=export)
    assert restored.status_code == 200
    assert restored.json()["detokenized_text"] == text
    assert restored.json()["replacements"] == 2


@pytest.mark.parametrize("entities, expected", [
    (["IBAN"], "IBAN: [IBAN_1]."),
    (["IBAN", "IBAN_CODE"], "IBAN: [IBAN_1]."),
    (["IBAN_CODE"], "IBAN: [IBAN_CODE_1]."),
    (["EMAIL_ADDRESS"], "IBAN: GB05TEST00000000000000."),
])
def test_iban_entity_selection(client, entities, expected):
    response = client.post("/api/sanitize", json={
        "text": "IBAN: GB05TEST00000000000000.", "presidio_config": {"entities": entities},
    })
    assert response.status_code == 200
    assert response.json()["sanitized_text"] == expected


def test_iban_label_alone_does_not_override_checksum(client):
    text = "IBAN: GB00TEST00000000000000. The IBAN field is optional."
    response = client.post("/api/sanitize", json={
        "text": text, "presidio_config": {"entities": ["IBAN"]},
    })
    assert response.status_code == 200
    assert response.json()["tokens"] == []
    assert response.json()["sanitized_text"] == text


def test_session_status_is_scoped_and_does_not_renew(client, monkeypatch):
    from types import SimpleNamespace
    from uuid import uuid4

    now = 1000
    monkeypatch.setattr("app.services.tokenmap_service.time", SimpleNamespace(time=lambda: now))
    service = app.state.token_map_service
    endpoint = "/api/session/status"
    review = client.post("/api/sanitize", json={"text": "one@example.com"}).json()
    ref = {"token_map_id": review["token_map_id"]}
    issue(client, client.post("/api/sanitize", json={"text": "two@example.com"}).json())
    assert client.post(endpoint, json=ref).json() == {
        "revision": 1, "expires_in_ms": service.ttl_seconds * 1000, "retained": [],
    }
    now += 0.25
    first = issue(client, review)
    assert client.post("/api/detokenize", json=first).json()["detokenized_text"] == "one@example.com"
    retained = [first["namespace"]]
    assert client.post("/api/exports/retained", json=ref).json() == retained
    assert client.post(endpoint, json=ref).json() == {
        "revision": 1, "expires_in_ms": service.ttl_seconds * 1000 - 250, "retained": retained,
    }
    assert client.post("/api/tokens/revert", json={**ref, "token": review["tokens"][0]["token"]}).status_code == 200
    now += service.ttl_seconds - 0.125
    assert client.post(endpoint, json=ref).json() == {
        "revision": 2, "expires_in_ms": 125, "retained": retained,
    }
    now += 0.125
    expired = client.post(endpoint, json=ref)
    assert expired.status_code == 404
    assert expired.json() == client.post(endpoint, json={"token_map_id": str(uuid4())}).json()
    assert expired.json()["code"] == "TOKEN_MAP_NOT_FOUND"


@pytest.mark.parametrize("change", ["expire", "delete", "evict", "reuse", "edit", "expire_invalid"])
def test_restore_rechecks_frozen_export_after_computation(client, monkeypatch, change):
    from app.services.exports import Export
    from app.services.tokenmap_service import MAX_EXPORTS

    review = client.post("/api/sanitize", json={"text": "sample@example.com"}).json()
    body = issue(client, review)
    key = UUID(body["token_map_id"])
    service = app.state.token_map_service
    original = Export.restore
    if change == "expire_invalid":
        body["text"] += "[ID_1]"

    def restore_then_change(snapshot, reply):
        try:
            return original(snapshot, reply)
        finally:
            entry = service.get_token_map_entry(key)
            if change.startswith("expire"):
                entry.expires_at = 0
            elif change == "delete":
                service.delete_token_map(key)
            elif change in ("evict", "reuse"):
                for _ in range(MAX_EXPORTS):
                    service.issue_export(key, 1)
                if change == "reuse":
                    # Even an identical replacement must not authorize the old result.
                    monkeypatch.setattr("app.services.exports.token_hex", lambda _: snapshot.namespace)
                    replacement = service.issue_export(key, 1)
                    assert replacement == snapshot and replacement is not snapshot
            else:
                assert service.update_token_map_entry_after_manual_tokenization(key, entry, entry.mappings, [])

    monkeypatch.setattr(Export, "restore", restore_then_change)
    result = client.post("/api/detokenize", json=body)
    if change == "edit":
        assert result.status_code == 200
        assert result.json()["detokenized_text"] == "sample@example.com"
    else:
        assert result.status_code == 404
        assert result.json()["code"] == ("EXPORT_UNAVAILABLE" if change in ("evict", "reuse") else "TOKEN_MAP_NOT_FOUND")
        assert result.json()["details"] is None
        assert "detokenized_text" not in result.json()
        assert "sample@example.com" not in result.text
