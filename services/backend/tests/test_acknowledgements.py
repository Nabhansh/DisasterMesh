"""Tests for delivery acknowledgements."""

from __future__ import annotations

from app.protocol.models import MessageEnvelope
from app.router.engine import RouterEngine, MessageType


def test_inbound_ack_marks_delivery(engine) -> None:
    # Simulate: engine node originated a message to "remote", remote acks back.
    engine.record_delivery_attempt("m-1", "remote")
    assert not engine.is_acknowledged("m-1", "remote")

    ack = MessageEnvelope(
        message_id="ack-1", sender_id="remote", destination_id=engine.node_id,
        message_type=MessageType.ACK,
        timestamp="2026-01-01T00:00:00+00:00", ttl=5, hop_count=0,
        payload={"ack_for": "m-1", "status": "delivered"}, protocol_version="1.0.0",
    )
    decision = engine.receive(ack)
    assert decision.reason == "ack_consumed"
    assert engine.is_acknowledged("m-1", "remote")


def test_pending_acks_excludes_acknowledged(engine) -> None:
    engine.record_delivery_attempt("m-1", "remote1")
    engine.record_delivery_attempt("m-2", "remote2")
    # ack m-1
    ack = MessageEnvelope(
        message_id="ack-1", sender_id="remote1", destination_id=engine.node_id,
        message_type=MessageType.ACK, timestamp="2026-01-01T00:00:00+00:00",
        ttl=5, hop_count=0,
        payload={"ack_for": "m-1", "status": "delivered"}, protocol_version="1.0.0",
    )
    engine.receive(ack)
    pending = engine.pending_acks()
    pending_ids = {(p.message_id, p.recipient_id) for p in pending}
    assert ("m-1", "remote1") not in pending_ids
    assert ("m-2", "remote2") in pending_ids


def test_never_claims_delivery_without_ack(engine) -> None:
    """Delivery state starts unacknowledged; only an inbound ACK flips it."""
    engine.record_delivery_attempt("m-1", "remote")
    assert engine.is_acknowledged("m-1", "remote") is False
