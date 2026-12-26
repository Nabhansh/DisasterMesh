"""CRUD for the ``devices`` table — local device information.

Stores this node's identity and metadata. Durable across restarts so the node
keeps the same device id and profile.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from app.persistence.database import DEFAULT_DB_PATH, transaction
from app.persistence.models import DeviceInfo


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def upsert_device(device: DeviceInfo, db_path: str = DEFAULT_DB_PATH) -> DeviceInfo:
    """Insert or replace the local device record."""
    now = _now()
    with transaction(db_path) as conn:
        conn.execute(
            """
            INSERT INTO devices (device_id, device_name, platform, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                device.device_id,
                device.device_name,
                device.platform,
                device.created_at or now,
                now,
            ),
        )
    return DeviceInfo(
        **{**device.__dict__, "created_at": device.created_at or now, "updated_at": now},
    )


def get_device(device_id: str, db_path: str = DEFAULT_DB_PATH) -> Optional[DeviceInfo]:
    with transaction(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM devices WHERE device_id = ?", (device_id,)
        ).fetchone()
    if row is None:
        return None
    return _row_to_device(row)


def _row_to_device(row) -> DeviceInfo:
    return DeviceInfo(
        device_id=row["device_id"],
        device_name=row["device_name"],
        platform=row["platform"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )
