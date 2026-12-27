import logging
import time
from dataclasses import dataclass
from threading import Lock, Timer
from typing import Dict, List, Optional
from uuid import UUID, uuid4

from app.models.requests import TokenUpdate
from app.services.exports import Export, Restoration, prepare_export

logger = logging.getLogger(__name__)


# Retired values can overlap across edits. Bound their total even with TTL renewal.
MAX_RETIRED_CHARS = 2_000_000
MAX_EXPORTS = 10


class ExportUnavailable(Exception):
    """No matching export in this live session."""


class EditConflict(Exception):
    """The requested edit is incompatible with the current session."""


@dataclass(frozen=True)
class SessionStatus:
    revision: int
    expires_in_ms: int
    retained: tuple[str, ...]


class TokenMapData:
    """
    Holds token mapping data along with its creation and expiry timestamps,
    original text, and active occurrences. Reviews are replaced atomically.
    The bounded tuple of frozen exports is updated under the service lock.
    """

    def __init__(self, mappings: Dict[str, Dict], original_text: str, tokens_info_raw: List[Dict], ttl_seconds: int,
                 revision: int = 1, exports: tuple[Export, ...] = ()):
        self.revision = revision
        self.exports = exports
        self.mappings = mappings
        self.original_text = original_text
        self.tokens_info_raw = tokens_info_raw
        self.created_at = time.time()
        self.expires_at = self.created_at + ttl_seconds

    def is_expired(self) -> bool:
        return time.time() >= self.expires_at


class TokenMapService:
    """
    Service for managing in-memory token mappings with a time-to-live (TTL).
    """

    def __init__(self, ttl_seconds: int = 3600, cleanup_interval_seconds: int = 300):
        self._lock = Lock()
        self.token_maps: Dict[UUID, TokenMapData] = {}
        self.ttl_seconds = ttl_seconds
        self.cleanup_interval_seconds = cleanup_interval_seconds
        self._start_cleanup_task()
        logger.info(f"TokenMapService initialized with TTL: {ttl_seconds}s, Cleanup Interval: {cleanup_interval_seconds}s")

    def _start_cleanup_task(self):
        """
        Starts a background task to periodically clean up expired token maps.
        """
        self._cleanup_timer = Timer(self.cleanup_interval_seconds, self._cleanup_expired_maps)
        self._cleanup_timer.daemon = True  # Allow program to exit even if timer is running
        self._cleanup_timer.start()
        logger.debug("Started background cleanup task for token maps.")

    def _cleanup_expired_maps(self):
        """
        Removes expired token maps from storage.
        """
        with self._lock:
            expired_ids = [uid for uid, data in self.token_maps.items() if data.is_expired()]
            for uid in expired_ids:
                del self.token_maps[uid]
        
        # Reschedule the cleanup task
        self._start_cleanup_task()
        logger.debug(f"Token map cleanup completed. {len(expired_ids)} maps removed.")

    def create_token_map(self, mappings: Dict[str, Dict], original_text: str, tokens_info_raw: List[Dict]) -> UUID:
        """
        Creates a new token map and stores it.

        Args:
            mappings (Dict[str, Dict]): A dictionary mapping tokens to their original values and entity types.

        Returns:
            UUID: The unique ID of the created token map.
        """
        token_map_id = uuid4()
        with self._lock:
            self.token_maps[token_map_id] = TokenMapData(mappings, original_text, tokens_info_raw, self.ttl_seconds)
        logger.info(f"Created token map with {len(mappings)} entries.")
        return token_map_id

    def get_token_map(self, token_map_id: UUID) -> Optional[Dict[str, Dict]]:
        entry = self.get_token_map_entry(token_map_id)
        return entry.mappings if entry else None

    def update_token_map(self, token_map_id: UUID, updates: List[TokenUpdate]) -> bool:
        """Legacy corrections may only confirm existing bindings, never change them."""
        entry = self.get_token_map_entry(token_map_id)
        if entry is None:
            return False
        for update in updates:
            binding = entry.mappings.get(update.token)
            if (not binding or binding["original_value"] != update.original_value
                    or binding["entity_type"] != update.entity_type):
                raise EditConflict
        return True

    def delete_token_map(self, token_map_id: UUID) -> bool:
        with self._lock:
            return self.token_maps.pop(token_map_id, None) is not None

    def _live_entry_locked(self, token_map_id: UUID, now: float) -> Optional[TokenMapData]:
        entry = self.token_maps.get(token_map_id)
        if entry and now >= entry.expires_at:
            del self.token_maps[token_map_id]
            return None
        return entry

    def get_token_map_entry(self, token_map_id: UUID) -> Optional[TokenMapData]:
        with self._lock:
            return self._live_entry_locked(token_map_id, time.time())

    def session_status(self, token_map_id: UUID) -> SessionStatus:
        """Sample one live review and its retained identifiers without renewing it."""
        with self._lock:
            now = time.time()
            entry = self._live_entry_locked(token_map_id, now)
            if entry is None:
                raise ExportUnavailable
            return SessionStatus(
                revision=entry.revision,
                expires_in_ms=int((entry.expires_at - now) * 1000),
                retained=tuple(item.namespace for item in entry.exports),
            )

    def update_token_map_entry_after_manual_tokenization(
        self, token_map_id: UUID, expected: TokenMapData,
        token_mapping: Dict[str, Dict], tokens_info: List[Dict],
    ) -> bool:
        """Publish history and active spans together, renewing only a live snapshot."""
        if any(token_mapping.get(key) != value for key, value in expected.mappings.items()):
            raise EditConflict
        active = {row["token"] for row in tokens_info}
        retired_chars = sum(
            len(token) + len(details["original_value"])
            for token, details in token_mapping.items() if token not in active
        )
        if retired_chars > MAX_RETIRED_CHARS:
            raise EditConflict
        with self._lock:
            current = self._live_entry_locked(token_map_id, time.time())
            if current is None:
                return False
            if current is not expected:
                raise EditConflict
            self.token_maps[token_map_id] = TokenMapData(
                token_mapping, expected.original_text, tokens_info, self.ttl_seconds,
                current.revision + 1, current.exports,
            )
            return True

    def issue_export(self, token_map_id: UUID, revision: int) -> Export:
        entry = self.get_token_map_entry(token_map_id)
        if entry is None:
            raise ExportUnavailable
        if entry.revision != revision:
            raise EditConflict

        # Render outside the lock, then check liveness and revision at publication.
        snapshot = prepare_export(revision, entry.original_text, entry.tokens_info_raw)
        with self._lock:
            current = self._live_entry_locked(token_map_id, time.time())
            if current is None:
                raise ExportUnavailable
            if current is not entry or any(e.namespace == snapshot.namespace for e in entry.exports):
                raise EditConflict
            entry.exports = (*entry.exports, snapshot)[-MAX_EXPORTS:]
            return snapshot

    def _retained_export(self, token_map_id: UUID, namespace: str) -> Export:
        with self._lock:
            entry = self._live_entry_locked(token_map_id, time.time())
            if entry is not None:
                for snapshot in entry.exports:
                    if snapshot.namespace == namespace:
                        return snapshot
            raise ExportUnavailable

    def restore_export(self, token_map_id: UUID, namespace: str, reply: str) -> Restoration:
        snapshot = self._retained_export(token_map_id, namespace)
        try:
            return snapshot.restore(reply)
        finally:
            # Edits preserve frozen exports. Check identity, even before releasing
            # an invalid-reply report, in case of eviction or namespace reuse.
            if self._retained_export(token_map_id, namespace) is not snapshot:
                raise ExportUnavailable
