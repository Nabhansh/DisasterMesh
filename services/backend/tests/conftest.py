"""Pytest fixtures shared across backend tests."""

from __future__ import annotations

import pytest

from app.protocol.models import MessageEnvelope
from app.protocol.validator import validate_envelope
from app.router.engine import RouterEngine


@pytest.fixture
def engine() -> RouterEngine:
    return RouterEngine(node_id="test-node", ttl_default=8)


@pytest.fixture
def sample_envelope() -> MessageEnvelope:
    return MessageEnvelope.now(
        sender_id="node-a",
        destination_id="node-b",
        message_type="emergency_report",
        payload={"type": "injury", "people_affected": 3, "severity": "high"},
        ttl=5,
    )


@pytest.fixture
def sample_dict(sample_envelope: MessageEnvelope) -> dict:
    return sample_envelope.to_dict()
