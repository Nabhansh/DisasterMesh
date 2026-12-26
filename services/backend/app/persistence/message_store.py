"""CRUD for the ``messages`` table — durable storage of message envelopes.

Every message that is originated or received is persisted here before it is
handed to the ``RouterEngine``, so it survives application restarts.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Optional

from app.persistence.database import DEFAULT_DB_PATH, transaction
from app.persistence.models import StoredMessage


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def upsert_message(
    msg: StoredMessage, db_path: str = DEFAULT_DB_PATH
) -> StoredMessage:
    """Insert or replace a stored message. Returns the message with timestamps."""
    now = _now()
    with transaction(db_path) as conn:
        conn.execute(
            """
            INSERT INTO messages (
                message_id, sender_id, destination_id, message_type, timestamp,
                ttl, hop_count, payload, protocol_version, signature,
                status, direction, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                msg.message_id,
                msg.sender_id,
                msg.destination_id,
                msg.message_type,
                msg.timestamp,
                msg.ttl,
                msg.hop_count,
                json.dumps(msg.payload),
                msg.protocol_version,
                msg.signature,
                msg.status,
                msg.direction,
                msg.created_at or now,
                now,
            ),
        )
    return StoredMessage(
        **{**msg.__dict__, "updated_at": now, "created_at": msg.created_at or now},
    )


def get_message(message_id: str, db_path: str = DEFAULT_DB_PATH) -> Optional[StoredMessage]:
    """Fetch a stored message by id, or None if not present."""
    with transaction(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM messages WHERE message_id = ?", (message_id,)
        ).fetchone()
    if row is None:
        return None
    return _row_to_message(row)


def list_messages(
    status: Optional[str] = None,
    direction: Optional[str] = None,
    limit: int = 200,
    db_path: str = DEFAULT_DB_PATH,
) -> list[StoredMessage]:
    """List stored messages, optionally filtered by status/direction."""
    sql = "SELECT * FROM messages"
    params: list[Any] = []
    clauses = []
    if status is not None:
        clauses.append("status = ?")
        params.append(status)
    if direction is not None:
        clauses.append("direction = ?")
        params.append(direction)
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY created_at DESC LIMIT ?"
    params.append(limit)

    with transaction(db_path) as conn:
        rows = conn.execute(sql, params).fetchall()
    return [_row_to_message(r) for r in rows]


def update_status(message_id: str, status: str, db_path: str = DEFAULT_DB_PATH) -> bool:
    """Update the ``status`` of a stored message. Returns True if a row changed."""
    now = _now()
    with transaction(db_path) as conn:
        cur = conn.execute(
            "UPDATE messages SET status = ?, updated_at = ? WHERE message_id = ?",
            (status, now, message_id),
        )
    return cur.rowcount > 0


def delete_message(message_id: str, db_path: str = DEFAULT_DB_PATH) -> bool:
    """Delete a stored message (and its queue rows via cascade). Returns True if removed."""
    with transaction(db_path) as conn:
        cur = conn.execute("DELETE FROM messages WHERE message_id = ?", (message_id,))
    return cur.rowcount > 0


def _row_to_message(row) -> StoredMessage:
    return StoredMessage(
        message_id=row["message_id"],
        sender_id=row["sender_id"],
        destination_id=row["destination_id"],
        message_type=row["message_type"],
        timestamp=row["timestamp"],
        ttl=row["ttl"],
        hop_count=row["hop_count"],
        payload=json.loads(row["payload"]) if row["payload"] else {},
        protocol_version=row["protocol_version"],
        signature=row["signature"],
        status=row["status"],
        direction=row["direction"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )
