"""Message-routing engine.

Transport-agnostic: the engine receives envelopes, applies duplicate
suppression, TTL decrementing and hop-count incrementing, then hands the
envelope back to a caller-supplied ``send`` callback for actual transport
(BLE, Wi-Fi Direct, HTTP, WebSocket, simulated link).

The engine never claims delivery without an acknowledgement. Delivery state
is tracked per message_id per recipient.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Callable, Optional

from app.protocol.models import MessageEnvelope


class MessageType(str, Enum):
    EMERGENCY_REPORT = "emergency_report"
    CHAT_MESSAGE = "chat_message"
    ACK = "ack"
    DISCOVERY = "discovery"
    SYNC = "sync"
    KEEPALIVE = "keepalive"


@dataclass
class DeliveryState:
    """Tracks delivery acknowledgement state for one message -> one recipient."""
    message_id: str
    recipient_id: str
    acknowledged: bool = False
    ack_timestamp: Optional[str] = None
    attempts: int = 0
    last_attempt_timestamp: Optional[str] = None


@dataclass
class ForwardDecision:
    """Outcome of routing an envelope through this node."""
    forwarded: bool
    reason: str
    envelope: Optional[MessageEnvelope] = None
    ack_envelope: Optional[MessageEnvelope] = None  # generated ack, if any


class RouterEngine:
    """Core message-routing engine.

    Args:
        node_id: This node's unique identifier.
        ttl_default: Default TTL for messages originated here.
        dedup_window: Number of recent message_ids to remember for duplicate
            suppression (bounded to avoid unbounded memory growth).
        send: Optional callback(envelope) -> None invoked when an envelope
            should be forwarded/delivered over the transport.
    """

    def __init__(
        self,
        node_id: str,
        *,
        ttl_default: int = 8,
        dedup_window: int = 4096,
        send: Optional[Callable[[MessageEnvelope], None]] = None,
    ) -> None:
        self.node_id = node_id
        self.ttl_default = ttl_default
        self.dedup_window = dedup_window
        self.send = send

        # Duplicate suppression: message_ids already processed by this node.
        self._seen: list[str] = []
        self._seen_set: set[str] = set()

        # Delivery state: (message_id, recipient_id) -> DeliveryState
        self._delivery: dict[tuple[str, str], DeliveryState] = {}

        # Inbound queue for this node (messages addressed to it or broadcast).
        self.inbox: list[MessageEnvelope] = []

    # ------------------------------------------------------------------ #
    # Duplicate suppression
    # ------------------------------------------------------------------ #
    def _is_duplicate(self, message_id: str) -> bool:
        return message_id in self._seen_set

    def _record_seen(self, message_id: str) -> None:
        if message_id in self._seen_set:
            return
        self._seen.append(message_id)
        self._seen_set.add(message_id)
        if len(self._seen) > self.dedup_window:
            old = self._seen.pop(0)
            self._seen_set.discard(old)

    # ------------------------------------------------------------------ #
    # Public API
    # ------------------------------------------------------------------ #
    def receive(self, envelope: MessageEnvelope) -> ForwardDecision:
        """Process an inbound envelope.

        Returns a ForwardDecision describing what the engine did with it.
        """
        # 1. Reject messages addressed to nobody meaningful.
        if not envelope.destination_id:
            return ForwardDecision(False, "no destination", envelope=envelope)

        # 2. Duplicate suppression.
        if self._is_duplicate(envelope.message_id):
            return ForwardDecision(False, "duplicate", envelope=envelope)
        self._record_seen(envelope.message_id)

        # 3. TTL check — drop at 0 (decrement happens on forward).
        if envelope.ttl <= 0:
            return ForwardDecision(False, "ttl_expired", envelope=envelope)

        # 4. If this node is the destination (unicast) or the message is a
        #    broadcast, deliver to local inbox.
        is_for_me = envelope.destination_id == self.node_id
        is_broadcast = envelope.destination_id == "broadcast"

        if is_for_me and envelope.message_type == MessageType.ACK:
            # 4a. Inbound ack — update delivery state.
            self._handle_inbound_ack(envelope)
            return ForwardDecision(False, "ack_consumed", envelope=envelope)

        ack_envelope: Optional[MessageEnvelope] = None
        if is_for_me or is_broadcast:
            # 4b. Deliver to local inbox; generate an ack for unicast delivery.
            self.inbox.append(envelope)
            if is_for_me and envelope.message_type != MessageType.ACK:
                ack_envelope = self._make_ack(envelope)
            return ForwardDecision(
                True, "delivered_locally", envelope=envelope,
                ack_envelope=ack_envelope,
            )

        # 5. Forward to neighbors (multi-hop). Decrement TTL, increment hop_count.
        forwarded_envelope = MessageEnvelope(
            message_id=envelope.message_id,
            sender_id=envelope.sender_id,
            destination_id=envelope.destination_id,
            message_type=envelope.message_type,
            timestamp=envelope.timestamp,
            ttl=envelope.ttl - 1,
            hop_count=envelope.hop_count + 1,
            payload=envelope.payload,
            protocol_version=envelope.protocol_version,
            signature=envelope.signature,
        )
        if self.send is not None:
            self.send(forwarded_envelope)
        return ForwardDecision(True, "forwarded", envelope=forwarded_envelope)

    def originate(self, sender_id: str, destination_id: str, message_type: str,
                  payload: dict[str, Any], ttl: Optional[int] = None) -> MessageEnvelope:
        """Create and route a new message from this node."""
        envelope = MessageEnvelope.now(
            sender_id=sender_id,
            destination_id=destination_id,
            message_type=message_type,
            payload=payload,
            ttl=ttl if ttl is not None else self.ttl_default,
        )
        self._record_seen(envelope.message_id)
        if destination_id == self.node_id:
            self.inbox.append(envelope)
            return envelope
        if self.send is not None:
            self.send(envelope)
        return envelope

    def send_ack(self, original: MessageEnvelope) -> MessageEnvelope:
        """Build and send an acknowledgement for ``original``."""
        ack = self._make_ack(original)
        if self.send is not None:
            self.send(ack)
        return ack

    # ------------------------------------------------------------------ #
    # Internal helpers
    # ------------------------------------------------------------------ #
    def _make_ack(self, original: MessageEnvelope) -> MessageEnvelope:
        return MessageEnvelope(
            message_id=str(uuid.uuid4()),
            sender_id=self.node_id,
            destination_id=original.sender_id,
            message_type=MessageType.ACK,
            timestamp=datetime.now(timezone.utc).isoformat(),
            ttl=self.ttl_default,
            hop_count=0,
            payload={"ack_for": original.message_id, "status": "delivered"},
            protocol_version=original.protocol_version,
        )

    def _handle_inbound_ack(self, ack: MessageEnvelope) -> None:
        ack_for = ack.payload.get("ack_for") if ack.payload else None
        if not ack_for:
            return
        key = (ack_for, ack.sender_id)
        state = self._delivery.get(key)
        if state is None:
            state = DeliveryState(message_id=ack_for, recipient_id=ack.sender_id)
            self._delivery[key] = state
        state.acknowledged = True
        state.ack_timestamp = ack.timestamp

    def record_delivery_attempt(self, message_id: str, recipient_id: str) -> DeliveryState:
        """Called by the caller when a delivery attempt is made (for retry tracking)."""
        key = (message_id, recipient_id)
        state = self._delivery.get(key)
        if state is None:
            state = DeliveryState(message_id=message_id, recipient_id=recipient_id)
            self._delivery[key] = state
        state.attempts += 1
        state.last_attempt_timestamp = datetime.now(timezone.utc).isoformat()
        return state

    def is_acknowledged(self, message_id: str, recipient_id: str) -> bool:
        state = self._delivery.get((message_id, recipient_id))
        return bool(state and state.acknowledged)

    def pending_acks(self) -> list[DeliveryState]:
        """Delivery states awaiting acknowledgement (caller may retry these)."""
        return [s for s in self._delivery.values() if not s.acknowledged]
