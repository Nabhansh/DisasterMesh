"""TTL expiration for durable messages (Phase 2).

Marks messages whose TTL (hops) has been fully consumed as ``expired`` so they
are no longer retried or delivered. Per the shared schema, TTL is measured in
hops and is decremented at each hop; a message with ``hop_count >= ttl`` has
exhausted its TTL and must be dropped.
"""

from __future__ import annotations

from typing import List

from app.persistence.database import DEFAULT_DB_PATH
from app.persistence.message_store import list_messages, update_status


class TTLManager:
    """Expire messages that have consumed their TTL budget.

    Args:
        db_path: SQLite database path.
    """

    def __init__(self, db_path: str = DEFAULT_DB_PATH) -> None:
        self.db_path = db_path

    def expire(self, limit: int = 200) -> List[str]:
        """Mark TTL-exhausted messages as expired.

        Returns the list of message ids that were expired in this call.
        """
        expired_ids: List[str] = []
        for msg in list_messages(db_path=self.db_path, limit=limit):
            if msg.status == "expired":
                continue
            # TTL of 0 means "no hops allowed" -> already exhausted.
            if msg.ttl > 0 and msg.hop_count >= msg.ttl:
                update_status(msg.message_id, "expired", db_path=self.db_path)
                expired_ids.append(msg.message_id)
        return expired_ids
