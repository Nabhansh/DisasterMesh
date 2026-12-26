"""Tests for TTL decrementing and multi-hop routing."""

from __future__ import annotations

from app.protocol.models import MessageEnvelope
from app.router.engine import RouterEngine, MessageType


def make_env(sender="a", dest="broadcast", ttl=3, hops=0) -> MessageEnvelope:
    return MessageEnvelope(
        message_id="m-fixed",
        sender_id=sender,
        destination_id=dest,
        message_type=MessageType.EMERGENCY_REPORT,
        timestamp="2026-01-01T00:00:00+00:00",
        ttl=ttl,
        hop_count=hops,
        payload={"msg": "hello"},
        protocol_version="1.0.0",
    )


def test_ttl_decremented_on_forward() -> None:
    forwarded = []
    engine = RouterEngine(node_id="mid", send=lambda e: forwarded.append(e))
    env = make_env(sender="a", dest="c", ttl=3)
    decision = engine.receive(env)
    assert decision.forwarded is True
    assert decision.reason == "forwarded"
    assert forwarded[0].ttl == 2
    assert forwarded[0].hop_count == 1


def test_ttl_zero_dropped() -> None:
    engine = RouterEngine(node_id="mid")
    # A message arriving with ttl=0 is dropped without forwarding.
    env0 = MessageEnvelope(
        message_id="m-ttl-zero",
        sender_id="a", destination_id="c",
        message_type=MessageType.EMERGENCY_REPORT,
        timestamp="2026-01-01T00:00:00+00:00",
        ttl=0, hop_count=0,
        payload={"msg": "hello"}, protocol_version="1.0.0",
    )
    decision0 = engine.receive(env0)
    assert decision0.reason == "ttl_expired"
    assert not decision0.forwarded


def test_multi_hop_path_a_b_c() -> None:
    """Simulate A -> B -> C. B forwards to C; C delivers locally."""
    hops = []

    def make_router(node_id, send_to):
        return RouterEngine(node_id=node_id, send=lambda e: send_to(e))

    c_inbox = []
    b = make_router("b", lambda e: hops.append(("b->c", e)))
    c = make_router("c", lambda e: c_inbox.append(e))

    # A originates to C via B.
    env = MessageEnvelope(
        message_id="m1", sender_id="a", destination_id="c",
        message_type=MessageType.EMERGENCY_REPORT,
        timestamp="2026-01-01T00:00:00+00:00", ttl=5, hop_count=0,
        payload={"sos": True}, protocol_version="1.0.0",
    )
    # B receives and forwards to C.
    d_b = b.receive(env)
    assert d_b.forwarded is True
    assert hops[0][0] == "b->c"
    assert hops[0][1].hop_count == 1
    assert hops[0][1].ttl == 4

    # C receives and delivers locally.
    d_c = c.receive(hops[0][1])
    assert d_c.forwarded is True
    assert d_c.reason == "delivered_locally"
    assert len(c.inbox) == 1
    assert c.inbox[0].message_id == "m1"


def test_unicast_delivered_locally_generates_ack(engine) -> None:
    env = MessageEnvelope(
        message_id="m-ack-test", sender_id="a", destination_id=engine.node_id,
        message_type=MessageType.EMERGENCY_REPORT,
        timestamp="2026-01-01T00:00:00+00:00", ttl=5, hop_count=0,
        payload={"sos": True}, protocol_version="1.0.0",
    )
    decision = engine.receive(env)
    assert decision.reason == "delivered_locally"
    assert decision.ack_envelope is not None
    assert decision.ack_envelope.message_type == MessageType.ACK
    assert decision.ack_envelope.destination_id == "a"
    assert decision.ack_envelope.payload["ack_for"] == "m-ack-test"
