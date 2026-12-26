"""Dataclasses for persisted durable-messaging entities.

These mirror the columns of the SQLite tables in ``app/persistence/database.py``
and are used by the store modules. They are plain data objects — no routing
logic lives here (that stays in ``app/router``).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class DeviceInfo:
    device_id: str
    device_name: str | None = None
    platform: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


@dataclass
class StoredMessage:
    message_id: str
    sender_id: str
    destination_id: str
    message_type: str
    timestamp: str
    ttl: int
    hop_count: int
    payload: dict[str, Any]
    protocol_version: str
    signature: str | None = None
    status: str = "created"          # created|queued|sent|delivered|acked|failed|expired
    direction: str = "outgoing"      # outgoing|incoming
    created_at: str | None = None
    updated_at: str | None = None

    def to_envelope_dict(self) -> dict[str, Any]:
        """Return the message as a protocol envelope dict (JSON Schema shaped)."""
        d: dict[str, Any] = {
            "message_id": self.message_id,
            "sender_id": self.sender_id,
            "destination_id": self.destination_id,
            "message_type": self.message_type,
            "timestamp": self.timestamp,
            "ttl": self.ttl,
            "hop_count": self.hop_count,
            "payload": self.payload,
            "protocol_version": self.protocol_version,
        }
        if self.signature is not None:
            d["signature"] = self.signature
        return d


@dataclass
class OutgoingQueueEntry:
    queue_id: int | None = None
    message_id: str = ""
    next_attempt: str = ""
    attempts: int = 0
    max_attempts: int = 5
    backoff_sec: int = 5
    status: str = "pending"          # pending|retry|completed|failed
    created_at: str | None = None
    updated_at: str | None = None


@dataclass
class IncomingQueueEntry:
    queue_id: int | None = None
    message_id: str = ""
    status: str = "pending"          # pending|processed|failed
    processed_at: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


@dataclass
class DeliveryAck:
    ack_id: int | None = None
    ack_for: str = ""
    recipient_id: str = ""
    status: str = "delivered"
    ack_timestamp: str = ""
    created_at: str | None = None


@dataclass
class SeenMessageId:
    message_id: str
    first_seen: str
    source_node: str
