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


def test_reconcile_repetitions_literals_and_omissions():
    source = "🙂A A [ID_1] ［RF:example:1］"
    snapshot = prepare_export(1, source, [
        {"start": i, "end": i + 1, "original_value": "A"} for i in (1, 3)
    ])
    token = f"[RF:{snapshot.namespace}:1]"
    exact = snapshot.restore(snapshot.payload)
    assert exact.text == source and exact.replacements == 4
    assert exact.report.unused == exact.report.missing_repeats == 0
    partial = snapshot.restore(token)
    assert partial.text == "A"
    assert partial.report.unused == 2 and partial.report.missing_repeats == 1
    assert snapshot.restore(token * 3).text == "AAA"
    assert snapshot.restore("🙂").report.unused == 3


def test_only_prefix_case_with_intact_identity_can_offer_an_edit(service):
    key = document(service, "private")
    first, second = (service.issue_export(key, 1) for _ in range(2))
    token = first.payload
    case = token.replace("RF", "rf")
    with pytest.raises(InvalidReply) as rejected:
        first.restore("🙂\n" + case * 2)
    report = rejected.value.report
    assert report.first_line == 2 and report.repairable == report.altered == 2
    assert report.unused == 1
    for unsafe in (second.payload.lower(), token[1:-1], token[:-1], token.replace(first.namespace, "B" * 32),
                   token.replace(":1]", ":01]"), token.replace(":1]", ":99]"),
                   token.replace("RF:", "R F : "), token.replace(":", "："), "[ID_1]"):
        with pytest.raises(InvalidReply) as rejected:
            first.restore(token + unsafe)
        report = rejected.value.report
        assert not report.repairable and report.altered + report.unknown >= 1
        assert "private" not in repr(report)


def test_literal_prefix_collision_cannot_be_repaired(monkeypatch):
    namespace = "a" * 32
    monkeypatch.setattr("app.services.exports.token_hex", lambda _: namespace)
    literal = f"[rf:{namespace}:1]"
    source = "X " + literal
    snapshot = prepare_export(1, source, [{"start": 0, "end": 1, "original_value": "X"}])
    assert snapshot.restore(snapshot.payload).text == source
    with pytest.raises(InvalidReply) as rejected:
        snapshot.restore(literal)
    assert rejected.value.report.repairable == 0


@pytest.mark.parametrize("prefix", ["x\ry\r", "x\ny\n", "x\r\ny\r\n", "x\r\ny\r"])
def test_reply_line_numbers_preserve_file_endings(prefix):
    snapshot = prepare_export(1, "literal", [])
    with pytest.raises(InvalidReply) as rejected:
        snapshot.restore(prefix + "[RF:broken]")
    assert rejected.value.report.first_line == 3


def test_reserved_decimal_repertoire_and_exact_identity():
    # Python 3.11 knows Unicode 14. Include each decimal block added through 17.
    newer = (0x11F50, 0x1E4F0, 0x10D40, 0x116D0, 0x116DA, 0x11BF0,
             0x16130, 0x16D70, 0x1CCF0, 0x1E5F1, 0x11DE0)
    digits = {chr(i) for i in range(0x110000) if chr(i).isdecimal()}
    digits.update(chr(z + n) for z in newer for n in range(10))
    assert len(digits) == 770
    stem = "Ab" * 16 + "\u001f：\u0085"
    values = [stem + digit for digit in sorted(digits)]
    suffix = "\r\n" + stem + "² " + "a" * 32 + ":\ufeff1\t"
    source = " ".join(values) + suffix
    snapshot = prepare_export(1, source, [])
    issued = [f"[RF:{snapshot.namespace}:{i}]" for i in range(1, 771)]
    assert snapshot.payload == " ".join(issued) + suffix
    assert snapshot.restore(snapshot.payload).text.encode() == source.encode()
    assert snapshot.restore(issued[-1] + issued[0]).text == values[-1] + values[0]
    for z in newer:
        with pytest.raises(InvalidReply):
            snapshot.restore(issued[0] + stem + chr(z))
        with pytest.raises(InvalidReply):
            snapshot.restore(f"[RF:{snapshot.namespace}:{chr(z + 1)}]")
