"""Message envelope dataclasses built on the shared protocol schema.

These mirror protocol/schema.json so that the rest of the codebase can work
with typed objects while validation stays anchored to the shared schema.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any


@dataclass
class MessageEnvelope:
    message_id: str
    sender_id: str
    destination_id: str  # device id or "broadcast"
    message_type: str  # emergency_report | chat_message | ack | discovery | sync | keepalive
    timestamp: str  # ISO 8601 UTC
    ttl: int
    hop_count: int
    payload: dict[str, Any]
    protocol_version: str = "1.0.0"
    signature: str | None = None

    def to_dict(self) -> dict[str, Any]:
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

    @classmethod
    def now(cls, sender_id: str, destination_id: str, message_type: str,
            payload: dict[str, Any], ttl: int = 8) -> "MessageEnvelope":
        """Build a fresh envelope with a new message_id and current UTC timestamp."""
        return cls(
            message_id=str(uuid.uuid4()),
            sender_id=sender_id,
            destination_id=destination_id,
            message_type=message_type,
            timestamp=datetime.now(timezone.utc).isoformat(),
            ttl=ttl,
            hop_count=0,
            payload=payload,
        )

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "MessageEnvelope":
        return cls(
            message_id=data["message_id"],
            sender_id=data["sender_id"],
            destination_id=data["destination_id"],
            message_type=data["message_type"],
            timestamp=data["timestamp"],
            ttl=int(data["ttl"]),
            hop_count=int(data["hop_count"]),
            payload=data["payload"],
            protocol_version=data.get("protocol_version", "1.0.0"),
            signature=data.get("signature"),
        )
