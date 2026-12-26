"""CRUD for the ``delivery_acks`` table — persisted acknowledgements.

An acknowledgement is recorded here when a message is delivered locally, so
delivery state survives restarts. A message is never considered delivered
without a valid, persisted ACK.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from app.persistence.database import DEFAULT_DB_PATH, transaction
from app.persistence.models import DeliveryAck


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def record_ack(ack: DeliveryAck, db_path: str = DEFAULT_DB_PATH) -> DeliveryAck:
    """Insert or replace a delivery acknowledgement."""
    now = _now()
    with transaction(db_path) as conn:
        conn.execute(
            """
            INSERT INTO delivery_acks (
                ack_for, recipient_id, status, ack_timestamp, created_at
            ) VALUES (?, ?, ?, ?, ?)
            """,
            (
                ack.ack_for,
                ack.recipient_id,
                ack.status,
                ack.ack_timestamp or now,
                ack.created_at or now,
            ),
        )
    return DeliveryAck(
        **{**ack.__dict__, "created_at": ack.created_at or now},
    )


def get_ack(
    ack_for: str, recipient_id: str, db_path: str = DEFAULT_DB_PATH
) -> Optional[DeliveryAck]:
    """Fetch a persisted ACK for a message -> recipient pair."""
    with transaction(db_path) as conn:
        row = conn.execute(
            """
            SELECT * FROM delivery_acks
            WHERE ack_for = ? AND recipient_id = ?
            """,
            (ack_for, recipient_id),
        ).fetchone()
    if row is None:
        return None
    return _row_to_ack(row)


def is_acknowledged(
    ack_for: str, recipient_id: str, db_path: str = DEFAULT_DB_PATH
) -> bool:
    """True if a persisted ACK exists for this message -> recipient."""
    return get_ack(ack_for, recipient_id, db_path=db_path) is not None


def list_acks_for(ack_for: str, db_path: str = DEFAULT_DB_PATH) -> list[DeliveryAck]:
    """All persisted ACKs for a given message id."""
    with transaction(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM delivery_acks WHERE ack_for = ? ORDER BY ack_timestamp",
            (ack_for,),
        ).fetchall()
    return [_row_to_ack(r) for r in rows]


def delete_ack(
    ack_for: str, recipient_id: str, db_path: str = DEFAULT_DB_PATH
) -> bool:
    with transaction(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM delivery_acks WHERE ack_for = ? AND recipient_id = ?",
            (ack_for, recipient_id),
        )
    return cur.rowcount > 0


def _row_to_ack(row) -> DeliveryAck:
    return DeliveryAck(
        ack_id=row["ack_id"],
        ack_for=row["ack_for"],
        recipient_id=row["recipient_id"],
        status=row["status"],
        ack_timestamp=row["ack_timestamp"],
        created_at=row["created_at"],
    )
