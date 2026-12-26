"""Pytest for the simulated multi-node network.

SIMULATION ONLY — in-memory nodes, NOT hardware. Distinct from physical-device
tests which require real Android devices and BLE/Wi-Fi Direct.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]  # DisasterMesh project root
for p in (str(ROOT), str(ROOT / "services" / "backend")):
    if p not in sys.path:
        sys.path.insert(0, p)

from tests.mesh_simulator.simulated_network import SimulatedNetwork  # noqa: E402


def test_multi_hop_a_b_c() -> None:
    net = SimulatedNetwork()
    a = net.add_node("A")
    b = net.add_node("B")
    c = net.add_node("C")
    net.link("A", "B")
    net.link("B", "C")

    env = a.originate(
        destination_id="C", message_type="emergency_report",
        payload={"sos": True}, ttl=4,
    )
    net.deliver("A", env)

    assert len(c.received) == 1
    assert c.received[0].message_id == env.message_id
    # A originated (hop_count=0); B forwarded once to C -> hop_count=1, ttl=4-1=3.
    assert c.received[0].hop_count == 1
    assert c.received[0].ttl == 3  # 4 - 1 forward


def test_duplicate_suppression_across_network() -> None:
    net = SimulatedNetwork()
    a = net.add_node("A")
    b = net.add_node("B")
    net.link("A", "B")

    env = a.originate(destination_id="B", message_type="chat_message",
                      payload={"text": "hi"}, ttl=5)
    net.deliver("A", env)
    # Re-deliver the same message: B must suppress it.
    net.deliver("A", env)

    assert len(b.received) == 1
    assert any(d == "duplicate" for d in b.drops)


def test_ttl_expired_dropped() -> None:
    net = SimulatedNetwork()
    a = net.add_node("A")
    b = net.add_node("B")
    c = net.add_node("C")
    net.link("A", "B")
    net.link("B", "C")

    # ttl=1: A->B uses it up; B will forward with ttl=0, then C drops.
    env = a.originate(destination_id="C", message_type="emergency_report",
                      payload={"sos": True}, ttl=1)
    net.deliver("A", env)

    # B forwards to C with ttl=0; C must drop (ttl_expired).
    assert len(c.received) == 0
    assert any(d == "ttl_expired" for d in c.drops)


def test_ack_flow() -> None:
    net = SimulatedNetwork()
    a = net.add_node("A")
    c = net.add_node("C")
    net.link("A", "C")

    env = a.originate(destination_id="C", message_type="emergency_report",
                      payload={"sos": True}, ttl=5)
    net.deliver("A", env)

    # C generated an ACK; deliver it back to A.
    acks = list(c.acks_sent)
    assert len(acks) == 1
    net.deliver_to("C", acks[0].destination_id, acks[0])

    assert net.ack_pending_for("A", env.message_id, "C") is True
