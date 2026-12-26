import pytest

from app.services.exports import InvalidReply, prepare_export
from app.services.tokenmap_service import EditConflict, ExportUnavailable, MAX_EXPORTS, TokenMapService


@pytest.fixture
def service():
    maps = TokenMapService()
    yield maps
    maps._cleanup_timer.cancel()


def document(service, value):
    row = {"token": "[ID_1]", "original_value": value, "start": 0, "end": len(value)}
    return service.create_token_map({"[ID_1]": {"original_value": value}}, value, [row])


def test_selection_and_membership(service):
    a, b = document(service, "one"), document(service, "two")
    first, second = service.issue_export(a, 1), service.issue_export(b, 1)
    again = service.issue_export(a, 1)
    assert len({first.namespace, second.namespace, again.namespace}) == 3
    assert a.hex not in first.payload and str(a) not in first.payload
    with pytest.raises(ExportUnavailable):
        service.restore_export(a, second.namespace, second.payload)
    for invalid in (second.payload, again.payload, "[ID_1]", "[RF:broken", first.payload.replace(":1]", ":2]")):
        with pytest.raises(InvalidReply):
            service.restore_export(a, first.namespace, first.payload + invalid)
    assert service.restore_export(b, second.namespace, second.payload).text == "two"
    assert service.restore_export(a, first.namespace, first.payload).text == "one"
    plain = service.restore_export(a, first.namespace, "unchanged")
    assert plain.text == "unchanged" and plain.replacements == 0


def test_exact_once_and_literal_gaps(monkeypatch):
    namespace = "a" * 32
    monkeypatch.setattr("app.services.exports.token_hex", lambda _: namespace)
    original = f"[RF:{namespace}:2]"
    source = original + "🙂red red [ID_1] [RF:literal:1]\r\n"
    rows = [{"start": 0, "end": len(original), "original_value": original}]
    for i in (source.index("red"), source.rindex("red")):
        rows.append({"start": i, "end": i + 3, "original_value": "red"})
    snapshot = prepare_export(1, source, rows)
    assert snapshot.restore(snapshot.payload).text == source
    one, two = (f"[RF:{namespace}:{i}]" for i in (1, 2))
    assert snapshot.restore(two + one + two).text == "red" + original + "red"


def test_revision_and_lifetime(service):
    key = document(service, "one")
    before = service.get_token_map_entry(key)
    first = service.issue_export(key, 1)
    assert service.update_token_map_entry_after_manual_tokenization(key, before, before.mappings, [])
    with pytest.raises(EditConflict):
        service.issue_export(key, 1)
    second = service.issue_export(key, 2)
    assert second.payload == "one"
    with pytest.raises(InvalidReply):
        service.restore_export(key, second.namespace, first.payload.replace(first.namespace, second.namespace))
    assert service.restore_export(key, first.namespace, first.payload).text == "one"
    for _ in range(MAX_EXPORTS - 1):
        service.issue_export(key, 2)
    with pytest.raises(ExportUnavailable):
        service.restore_export(key, first.namespace, first.payload)
    assert service.restore_export(key, second.namespace, second.payload).text == "one"
    service.get_token_map_entry(key).expires_at = 0
    with pytest.raises(ExportUnavailable):
        service.restore_export(key, second.namespace, second.payload)


def test_deleted_during_issuance(service, monkeypatch):
    key = document(service, "one")

    def delete(*args):
        service.delete_token_map(key)
        return prepare_export(*args)

    monkeypatch.setattr("app.services.tokenmap_service.prepare_export", delete)
    with pytest.raises(ExportUnavailable):
        service.issue_export(key, 1)


def test_size_limits_never_issue_unreturnable_text_or_expand_without_bound(service, monkeypatch):
    from app.services.exports import ExportTooLarge

    key = document(service, "a" * 40)
    monkeypatch.setattr("app.services.exports.MAX_TEXT", 10)
    with pytest.raises(ExportTooLarge):
        service.issue_export(key, 1)
    assert service.get_token_map_entry(key).exports == ()
    monkeypatch.setattr("app.services.exports.MAX_TEXT", 79)
    export = service.issue_export(key, 1)
    with pytest.raises(InvalidReply):
        service.restore_export(key, export.namespace, export.payload * 2)
