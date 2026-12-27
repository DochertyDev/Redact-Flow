"""In-memory export snapshots. Only the payload may leave the application."""
import re
from collections import Counter
from dataclasses import dataclass, field
from secrets import token_hex
from types import MappingProxyType
from typing import Mapping

# Reserve the RF introducer (including damaged or truncated forms) and
# complete legacy placeholders. Protect these in literal gaps at issuance.
# Use the same scanner at issuance and restoration. Broader signatures
# (spacing, damaged delimiters, bare identifiers) can only block a reply.
_CANDIDATE = re.compile(
    r"[\[［{<](?i:\s*r\s*f(?:\s*[:：_-]|\s+(?=[a-f0-9]{16})))[^\[\]［］}>\r\n]*[\]］}>]?"
    r"|\[[^\[\]\r\n]+_[0-9]+\]"
    r"|(?i:rf(?:\s*[:：_-]|\s+(?=[a-f0-9]{16}))\s*[a-f0-9]{16,})"
    r"|[a-fA-F0-9]{32}\s*[:：_-]\s*\d+"
)
_TOKEN = re.compile(r"\[(?i:RF):[a-f0-9]{32}:[1-9][0-9]*\]")


MAX_TEXT = 3_000_000


class ExportTooLarge(Exception):
    """The prepared text must fit the reply input."""


@dataclass(frozen=True)
class Report:
    altered: int
    unknown: int
    repairable: int
    first_line: int
    unused: int
    missing_repeats: int


class InvalidReply(Exception):
    """No partial result may be returned."""

    def __init__(self, report: Report | None = None):
        super().__init__()
        self.report = report


@dataclass(frozen=True)
class Restoration:
    text: str = field(repr=False)
    replacements: int
    report: Report


@dataclass(frozen=True)
class Export:
    namespace: str
    revision: int
    payload: str = field(repr=False)
    _bindings: Mapping[str, str] = field(repr=False)
    _allow_prefix_edit: bool = field(repr=False)

    def restore(self, reply: str) -> Restoration:
        # Count exact occurrences against this immutable payload, including
        # escaped literals. Never infer identity from absent or nearby tokens.
        expected = Counter(m.group() for m in _TOKEN.finditer(self.payload))
        seen = Counter()
        altered = unknown = repairable = first_line = 0
        for match in _CANDIDATE.finditer(reply):
            token = match.group()
            if token in self._bindings:
                seen[token] += 1
                continue
            if not first_line:
                # Uploaded files retain CR and CRLF. Count each break once
                # without normalizing the reply or changing replacement offsets.
                end = match.start()
                first_line = 1 + reply.count("\n", 0, end) + reply.count("\r", 0, end) - reply.count("\r\n", 0, end)
            if _TOKEN.fullmatch(token):
                # Only the fixed introducer can vary. Even namespace case
                # and leading zeros in an ordinal are identity changes.
                if "[RF:" + token[4:] in self._bindings:
                    if self._allow_prefix_edit:
                        repairable += 1
                    altered += 1
                else:
                    unknown += 1
            elif re.fullmatch(r"\[[^\[\]\r\n]+_[0-9]+\]", token):
                unknown += 1
            else:
                altered += 1

        unused = len(expected.keys() - seen.keys())
        missing_repeats = sum(max(0, n - max(1, seen[t])) for t, n in expected.items())
        report = Report(altered, unknown, repairable, first_line, unused, missing_repeats)
        if altered or unknown:
            raise InvalidReply(report)

        # Bound the output before joining repeated replacements.
        remaining = MAX_TEXT

        def replace(match):
            nonlocal remaining
            value = self._bindings.get(match.group())
            if value is None or len(value) > remaining:
                raise InvalidReply
            remaining -= len(value)
            return value

        text, count = _CANDIDATE.subn(replace, reply)
        if len(text) > MAX_TEXT:
            raise InvalidReply
        return Restoration(text, count, report)


def prepare_export(revision: int, source: str, occurrences: list[dict]) -> Export:
    namespace = token_hex(16)
    bindings = {}
    identities = {}

    def encode(value):
        if value not in identities:
            placeholder = f"[RF:{namespace}:{len(identities) + 1}]"
            identities[value] = placeholder
            bindings[placeholder] = value
        return identities[value]

    def literal(gap):
        return _CANDIDATE.sub(lambda match: encode(match.group()), gap)

    parts = []
    cursor = 0
    for row in occurrences:
        start, end = row["start"], row["end"]
        if not cursor <= start < end <= len(source) or source[start:end] != row["original_value"]:
            raise ValueError("Inconsistent review spans.")
        parts.extend((literal(source[cursor:start]), encode(row["original_value"])))
        cursor = end
    parts.append(literal(source[cursor:]))
    payload = "".join(parts)
    if len(payload) > MAX_TEXT or len(payload.encode("utf-8")) > 5 * 1024 * 1024:
        raise ExportTooLarge
    # A literal reference to this namespace would make prefix edits ambiguous.
    return Export(namespace, revision, payload, MappingProxyType(bindings), namespace not in source)
