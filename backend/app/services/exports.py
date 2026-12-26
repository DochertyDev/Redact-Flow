"""In-memory export snapshots. Only the payload may leave the application."""
import re
from dataclasses import dataclass, field
from secrets import token_hex
from types import MappingProxyType
from typing import Mapping

# Reserve the RF introducer (including damaged or truncated forms) and
# complete legacy placeholders. Protect these in literal gaps at issuance.
_CANDIDATE = re.compile(r"\[(?i:RF:)[^\[\]\r\n]*\]?|\[[^\[\]\r\n]+_[0-9]+\]")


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
        def replace(match):
            value = self._bindings.get(match.group())
            if value is None:
                raise InvalidReply
            return value

        text, count = _CANDIDATE.subn(replace, reply)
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
    return Export(namespace, revision, "".join(parts), MappingProxyType(bindings))
