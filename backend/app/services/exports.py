"""In-memory export snapshots. Only the payload may leave the application."""
import re
from dataclasses import dataclass, field
from secrets import token_hex
from types import MappingProxyType
from typing import Mapping

# Reserve the RF introducer (including damaged or truncated forms) and
# complete legacy placeholders. Protect these in literal gaps at issuance.
_CANDIDATE = re.compile(r"\[(?i:RF:)[^\[\]\r\n]*\]?|\[[^\[\]\r\n]+_[0-9]+\]")


MAX_TEXT = 3_000_000


class ExportTooLarge(Exception):
    """The prepared text must fit the reply input."""


class InvalidReply(Exception):
    """No partial result may be returned."""


@dataclass(frozen=True)
class Restoration:
    text: str = field(repr=False)
    replacements: int


@dataclass(frozen=True)
class Export:
    namespace: str
    revision: int
    payload: str = field(repr=False)
    _bindings: Mapping[str, str] = field(repr=False)

    def restore(self, reply: str) -> Restoration:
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
        return Restoration(text, count)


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
    return Export(namespace, revision, payload, MappingProxyType(bindings))
