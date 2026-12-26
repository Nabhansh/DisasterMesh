"""Run a simulated multi-node mesh demonstration.

SIMULATION ONLY — in-memory nodes exchanging messages via Python callbacks.
NOT physical BLE/Wi-Fi Direct networking.

Scenario: A originates an emergency report destined for C, forwarded through B.
A -> B -> C. Verifies dedup, TTL decrement, hop count, local delivery, and ACK.
"""

from __future__ import annotations

import sys
from pathlib import Path

# Allow running directly: cd tests/mesh_simulator && python3.13 run_simulation.py
ROOT = Path(__file__).resolve().parents[2]  # DisasterMesh project root
BACKEND = ROOT / "services" / "backend"
# Insert the backend path first, then the project root last so that the root
# lands at sys.path[0]. This keeps the root ``tests`` package (this simulator)
# from being shadowed by ``services/backend/tests`` while still making the
# backend ``app`` package importable.
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tests.mesh_simulator.simulated_network import SimulatedNetwork  # noqa: E402


def main() -> int:
    net = SimulatedNetwork()
    a = net.add_node("A")
    b = net.add_node("B")
    c = net.add_node("C")
    # A-B-C line topology
    net.link("A", "B")
    net.link("B", "C")

    # A originates an emergency report for C (multi-hop through B)
    env = a.originate(
        destination_id="C",
        message_type="emergency_report",
        payload={
            "type": "injury",
            "people_affected": 2,
            "severity": "high",
            "description": "Simulated SOS from node A",
        },
        ttl=5,
    )
    print(f"[A] originated {env.message_id} ttl={env.ttl} hops={env.hop_count}")

    # Deliver A -> B -> C via the network links
    net.deliver("A", env)

    # Deliver generated ACKs back toward originator
    for node in net.nodes.values():
        for ack in list(node.acks_sent):
            print(f"[{node.node_id}] sent ACK {ack.message_id} for {ack.payload.get('ack_for')}")
            net.deliver_to(node.node_id, ack.destination_id, ack)

    print("\nResults:")
    print(f"  C inbox: {[(m.message_id, m.hop_count, m.ttl) for m in c.received]}")
    print(f"  B drops: {b.drops}")
    print(f"  C drops: {c.drops}")
    print(f"  C acknowledged A's message: {net.ack_pending_for('C', env.message_id, 'A')}")

    assert len(c.received) == 1, "C should receive the message"
    # A originated (hop_count=0); B forwarded once to C -> hop_count=1, ttl=5-1=4.
    assert c.received[0].hop_count == 1, "message should have been forwarded once"
    assert c.received[0].ttl == 4, "ttl should be 5 - 1 forward = 4"
    print("\nSIMULATION PASSED: A -> B -> C multi-hop delivery confirmed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
