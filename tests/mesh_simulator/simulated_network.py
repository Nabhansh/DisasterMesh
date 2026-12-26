"""In-memory simulated multi-node network.

Each ``SimulatedNode`` runs a real ``RouterEngine`` and nodes are wired
together with send callbacks. Messages travel A -> B -> C through genuine
router-engine forwarding (dedup, TTL decrement, hop increment, acks).

This is a SIMULATION: links are instantaneous Python callbacks, not radio
transmissions. It is used to verify routing logic before real Android BLE/
Wi-Fi Direct transport is integrated in PHASE 3.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional

from app.router.engine import MessageEnvelope, RouterEngine, MessageType


@dataclass
class Link:
    src: str
    dst: str


class SimulatedNode:
    """A node with a real RouterEngine wired into the simulated network."""

    def __init__(self, node_id: str, network: "SimulatedNetwork") -> None:
        self.node_id = node_id
        self.network = network
        self.engine = RouterEngine(
            node_id=node_id,
            send=self._send,
        )
        self.received: List[MessageEnvelope] = []
        self.sent: List[MessageEnvelope] = []
        self.acks_sent: List[MessageEnvelope] = []
        self.drops: List[str] = []  # reasons messages were dropped

    def _send(self, envelope: MessageEnvelope) -> None:
        self.sent.append(envelope)
        self.network.deliver(self.node_id, envelope)

    def receive(self, envelope: MessageEnvelope) -> None:
        decision = self.engine.receive(envelope)
        if decision.reason == "delivered_locally":
            self.received.append(decision.envelope)  # type: ignore[arg-type]
            if decision.ack_envelope is not None:
                self.acks_sent.append(decision.ack_envelope)
        elif decision.reason in ("ttl_expired", "duplicate", "no destination"):
            self.drops.append(decision.reason)
        # "forwarded" and "ack_consumed" handled internally by engine callbacks.

    def originate(self, destination_id: str, message_type: str,
                  payload: dict, ttl: int = 8) -> MessageEnvelope:
        env = self.engine.originate(
            sender_id=self.node_id,
            destination_id=destination_id,
            message_type=message_type,
            payload=payload,
            ttl=ttl,
        )
        return env


class SimulatedNetwork:
    """Wires simulated nodes together. Links are bidirectional by default."""

    def __init__(self) -> None:
        self.nodes: Dict[str, SimulatedNode] = {}
        self.links: List[Link] = []
        self.all_envelopes: List[MessageEnvelope] = []

    def add_node(self, node_id: str) -> SimulatedNode:
        node = SimulatedNode(node_id, self)
        self.nodes[node_id] = node
        return node

    def link(self, a: str, b: str) -> None:
        self.links.append(Link(a, b))
        self.links.append(Link(b, a))

    def neighbors(self, node_id: str) -> List[str]:
        return [l.dst for l in self.links if l.src == node_id]

    def deliver(self, src: str, envelope: MessageEnvelope) -> None:
        """Deliver an envelope from src to all of src's neighbors."""
        self.all_envelopes.append(envelope)
        for dst in self.neighbors(src):
            node = self.nodes.get(dst)
            if node is not None:
                node.receive(envelope)

    def deliver_to(self, src: str, dst: str, envelope: MessageEnvelope) -> None:
        """Direct unicast delivery to a specific node (bypasses neighbor list)."""
        node = self.nodes.get(dst)
        if node is not None:
            node.receive(envelope)

    def ack_pending_for(self, node_id: str, message_id: str, recipient_id: str) -> bool:
        return self.nodes[node_id].engine.is_acknowledged(message_id, recipient_id)
