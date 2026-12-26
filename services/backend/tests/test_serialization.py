"""Tests for message serialization (to_dict / from_dict round-trips)."""

from __future__ import annotations

import pytest

from app.protocol.models import MessageEnvelope


def test_round_trip(sample_envelope) -> None:
    d = sample_envelope.to_dict()
    restored = MessageEnvelope.from_dict(d)
    assert restored == sample_envelope
    assert restored.message_id == sample_envelope.message_id


def test_round_trip_survives_json(sample_envelope) -> None:
    import json

    d = sample_envelope.to_dict()
    restored = MessageEnvelope.from_dict(json.loads(json.dumps(d)))
    assert restored.message_id == sample_envelope.message_id
    assert restored.ttl == sample_envelope.ttl
    assert restored.hop_count == sample_envelope.hop_count


def test_originate_sets_defaults() -> None:
    env = MessageEnvelope.now(
        sender_id="s", destination_id="d", message_type="chat_message",
        payload={"text": "hello"}, ttl=4,
    )
    assert env.message_id
    assert env.sender_id == "s"
    assert env.destination_id == "d"
    assert env.ttl == 4
    assert env.hop_count == 0
    assert env.protocol_version == "1.0.0"
    assert env.signature is None
    # timestamp is parseable ISO 8601 UTC
    from datetime import datetime
    datetime.fromisoformat(env.timestamp)


def test_to_dict_excludes_none_signature(sample_envelope) -> None:
    d = sample_envelope.to_dict()
    assert "signature" not in d
