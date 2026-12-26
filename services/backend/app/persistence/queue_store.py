"""CRUD for the ``outgoing_queue`` and ``incoming_queue`` tables.

These are the durable outgoing and incoming queues. Messages sit here awaiting
transport delivery (outgoing) or application processing (incoming), and survive
restarts so nothing is lost when the app goes offline or restarts.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from app.persistence.database import DEFAULT_DB_PATH, transaction
from app.persistence.models import IncomingQueueEntry, OutgoingQueueEntry


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ------------------------------------------------------------------ #
# Outgoing queue
# ------------------------------------------------------------------ #
def enqueue_outgoing(
    entry: OutgoingQueueEntry, db_path: str = DEFAULT_DB_PATH
) -> OutgoingQueueEntry:
    """Insert or replace an outgoing queue entry."""
    now = _now()
    with transaction(db_path) as conn:
        conn.execute(
            """
            INSERT INTO outgoing_queue (
                message_id, next_attempt, attempts, max_attempts,
                backoff_sec, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry.message_id,
                entry.next_attempt,
                entry.attempts,
                entry.max_attempts,
                entry.backoff_sec,
                entry.status,
                entry.created_at or now,
                now,
            ),
        )
    return OutgoingQueueEntry(
        **{
            **entry.__dict__,
            "updated_at": now,
            "created_at": entry.created_at or now,
        }
    )


def get_outgoing(message_id: str, db_path: str = DEFAULT_DB_PATH) -> Optional[OutgoingQueueEntry]:
    """Fetch an outgoing queue entry by message id."""
    with transaction(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM outgoing_queue WHERE message_id = ?", (message_id,)
        ).fetchone()
    if row is None:
        return None
    return _row_to_outgoing(row)


def list_due_outgoing(
    limit: int = 100, db_path: str = DEFAULT_DB_PATH
) -> list[OutgoingQueueEntry]:
    """Return outgoing entries whose ``next_attempt`` is due (pending/retry)."""
    now = _now()
    with transaction(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM outgoing_queue
            WHERE status IN ('pending', 'retry') AND next_attempt <= ?
            ORDER BY next_attempt ASC LIMIT ?
            """,
            (now, limit),
        ).fetchall()
    return [_row_to_outgoing(r) for r in rows]


def update_outgoing_status(
    message_id: str,
    status: str,
    *,
    next_attempt: Optional[str] = None,
    attempts: Optional[int] = None,
    backoff_sec: Optional[int] = None,
    db_path: str = DEFAULT_DB_PATH,
) -> bool:
    """Update fields on an outgoing queue entry. Returns True if a row changed."""
    now = _now()
    sets = ["status = ?", "updated_at = ?"]
    params: list[Any] = [status, now]
    if next_attempt is not None:
        sets.append("next_attempt = ?")
        params.append(next_attempt)
    if attempts is not None:
        sets.append("attempts = ?")
        params.append(attempts)
    if backoff_sec is not None:
        sets.append("backoff_sec = ?")
        params.append(backoff_sec)
    params.append(message_id)

    with transaction(db_path) as conn:
        cur = conn.execute(
            f"UPDATE outgoing_queue SET {', '.join(sets)} WHERE message_id = ?",
            params,
        )
    return cur.rowcount > 0


def delete_outgoing(message_id: str, db_path: str = DEFAULT_DB_PATH) -> bool:
    with transaction(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM outgoing_queue WHERE message_id = ?", (message_id,)
        )
    return cur.rowcount > 0


# ------------------------------------------------------------------ #
# Incoming queue
# ------------------------------------------------------------------ #
def enqueue_incoming(
    entry: IncomingQueueEntry, db_path: str = DEFAULT_DB_PATH
) -> IncomingQueueEntry:
    """Insert or replace an incoming queue entry."""
    now = _now()
    with transaction(db_path) as conn:
        conn.execute(
            """
            INSERT INTO incoming_queue (
                message_id, status, processed_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?)
            """,
            (entry.message_id, entry.status, entry.processed_at,
             entry.created_at or now, now),
        )
    return IncomingQueueEntry(
        **{
            **entry.__dict__,
            "updated_at": now,
            "created_at": entry.created_at or now,
        }
    )


def get_incoming(message_id: str, db_path: str = DEFAULT_DB_PATH) -> Optional[IncomingQueueEntry]:
    with transaction(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM incoming_queue WHERE message_id = ?", (message_id,)
        ).fetchone()
    if row is None:
        return None
    return _row_to_incoming(row)


def list_pending_incoming(
    limit: int = 100, db_path: str = DEFAULT_DB_PATH
) -> list[IncomingQueueEntry]:
    with transaction(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM incoming_queue
            WHERE status = 'pending'
            ORDER BY created_at ASC LIMIT ?
            """,
            (limit,),
        ).fetchall()
    return [_row_to_incoming(r) for r in rows]


def mark_incoming_processed(message_id: str, db_path: str = DEFAULT_DB_PATH) -> bool:
    now = _now()
    with transaction(db_path) as conn:
        cur = conn.execute(
            """
            UPDATE incoming_queue
            SET status = 'processed', processed_at = ?, updated_at = ?
            WHERE message_id = ?
            """,
            (now, now, message_id),
        )
    return cur.rowcount > 0


def delete_incoming(message_id: str, db_path: str = DEFAULT_DB_PATH) -> bool:
    with transaction(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM incoming_queue WHERE message_id = ?", (message_id,)
        )
    return cur.rowcount > 0


# ------------------------------------------------------------------ #
# Row mappers
# ------------------------------------------------------------------ #
def _row_to_outgoing(row) -> OutgoingQueueEntry:
    return OutgoingQueueEntry(
        queue_id=row["queue_id"],
        message_id=row["message_id"],
        next_attempt=row["next_attempt"],
        attempts=row["attempts"],
        max_attempts=row["max_attempts"],
        backoff_sec=row["backoff_sec"],
        status=row["status"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _row_to_incoming(row) -> IncomingQueueEntry:
    return IncomingQueueEntry(
        queue_id=row["queue_id"],
        message_id=row["message_id"],
        status=row["status"],
        processed_at=row["processed_at"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )
