"""Tests for duplicate message suppression."""

from __future__ import annotations

import pytest

from app.protocol.models import MessageEnvelope
from app.router.engine import RouterEngine, MessageType


def test_duplicate_rejected(engine, sample_envelope) -> None:
    first = engine.receive(sample_envelope)
    assert first.forwarded or first.reason == "delivered_locally"
    # Re-sending the same envelope must be suppressed.
    second = engine.receive(sample_envelope)
    assert second.reason == "duplicate"
    assert not second.forwarded


def test_different_messages_not_duplicates(engine) -> None:
    e1 = MessageEnvelope.now("a", "b", "chat_message", {"text": "one"}, ttl=5)
    e2 = MessageEnvelope.now("a", "b", "chat_message", {"text": "two"}, ttl=5)
    d1 = engine.receive(e1)
    d2 = engine.receive(e2)
    assert d2.reason != "duplicate"


def test_originated_message_recorded_as_seen(engine) -> None:
    env = engine.originate("a", "broadcast", "discovery", {"x": 1})
    dup = engine.receive(env)
    assert dup.reason == "duplicate"
