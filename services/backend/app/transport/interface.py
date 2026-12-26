"""Transport interface.

Separates the routing engine from the communication technology. The engine is
transport-agnostic: it hands envelopes to a caller-supplied send callback, and
receives envelopes through a receive handler. Concrete transports (simulated,
Android BLE, Wi-Fi Direct) implement this ABC.

The simulated adapter is explicitly a simulation — it is NOT real Bluetooth or
Wi-Fi Direct communication. Real BLE/Wi-Fi Direct adapters are future work
(Phase 3+) and must not be faked here.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Callable, Optional

from app.protocol.models import MessageEnvelope


ReceiveHandler = Callable[[MessageEnvelope], None]


class Transport(ABC):
    """Abstract transport adapter.

    Args:
        node_id: This node's identifier.
    """

    def __init__(self, node_id: str) -> None:
        self.node_id = node_id
        self._receive_handler: Optional[ReceiveHandler] = None

    @abstractmethod
    def send(self, envelope: MessageEnvelope) -> None:
        """Send an envelope over the transport link."""

    @abstractmethod
    def set_receive_handler(self, handler: ReceiveHandler) -> None:
        """Register a callback invoked when an envelope is received."""

    def start(self) -> None:
        """Start the transport (default: no-op)."""

    def stop(self) -> None:
        """Stop the transport (default: no-op)."""

    def _deliver(self, envelope: MessageEnvelope) -> None:
        """Hand an inbound envelope to the registered receive handler."""
        if self._receive_handler is not None:
            self._receive_handler(envelope)
