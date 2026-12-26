"""Simulated transport adapter (Phase 2).

This is an in-process message bus used for local development and testing. It
is explicitly a SIMULATION — it does not use Bluetooth, Wi-Fi Direct, or any
real radio. Real BLE/Wi-Fi Direct adapters are future work (Phase 3+) and must
not be faked as genuine hardware communication.
"""

from __future__ import annotations

from typing import Dict

from app.protocol.models import MessageEnvelope
from app.transport.interface import ReceiveHandler, Transport


class SimulatedTransport(Transport):
    """In-process simulated transport.

    Nodes register themselves in a class-level registry. ``send`` routes an
    envelope to the destination node's receive handler, or fans out to every
    other registered node when the destination is ``"broadcast"``.

    Same-process delivery only — no sockets, no radio, no hardware.
    """

    # Class-level registry: node_id -> SimulatedTransport. Shared across all
    # instances so simulated nodes can reach each other within one process.
    _nodes: Dict[str, "SimulatedTransport"] = {}

    def __init__(self, node_id: str) -> None:
        super().__init__(node_id)
        SimulatedTransport._nodes[node_id] = self

    def send(self, envelope: MessageEnvelope) -> None:
        destination = envelope.destination_id
        if destination == "broadcast":
            for node_id, transport in SimulatedTransport._nodes.items():
                if node_id != self.node_id:
                    transport._deliver(envelope)
            return
        transport = SimulatedTransport._nodes.get(destination)
        if transport is not None:
            transport._deliver(envelope)
        # If the destination node is not registered, the message is dropped.
        # In a real mesh this would be queued for later delivery.

    def set_receive_handler(self, handler: ReceiveHandler) -> None:
        self._receive_handler = handler

    def start(self) -> None:
        """Simulated transports are always ready; no-op."""

    def stop(self) -> None:
        SimulatedTransport._nodes.pop(self.node_id, None)
