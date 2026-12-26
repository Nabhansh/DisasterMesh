"""CRUD for the ``seen_message_ids`` table — duplicate suppression across restarts.

The in-memory ``RouterEngine._seen`` set is lost on restart. This table
persists seen message ids so that a duplicate received after a restart is still
recognized and suppressed.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from app.persistence.database import DEFAULT_DB_PATH, transaction


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def is_seen(message_id: str, db_path: str = DEFAULT_DB_PATH) -> bool:
    """True if this message_id has been recorded as seen before."""
    with transaction(db_path) as conn:
        row = conn.execute(
            "SELECT 1 FROM seen_message_ids WHERE message_id = ?", (message_id,)
        ).fetchone()
    return row is not None


def record_seen(message_id: str, source_node: str, db_path: str = DEFAULT_DB_PATH) -> None:
    """Record that a message_id has been seen (idempotent)."""
    now = _now()
    with transaction(db_path) as conn:
        conn.execute(
            """
            INSERT INTO seen_message_ids (message_id, first_seen, source_node)
            VALUES (?, ?, ?)
            ON CONFLICT(message_id) DO NOTHING
            """,
            (message_id, now, source_node),
        )


def count_seen(db_path: str = DEFAULT_DB_PATH) -> int:
    with transaction(db_path) as conn:
        row = conn.execute("SELECT COUNT(*) AS c FROM seen_message_ids").fetchone()
    return int(row["c"]) if row else 0
