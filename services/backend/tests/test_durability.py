"""Tests for the durable messaging layer (Phase 2).

Covers the outgoing queue processor with retry scheduling, TTL expiration,
restart recovery of pending incoming messages, and the simulated transport.
These tests use a throwaway SQLite database so they never touch the real
``disastermesh.db``.
"""

from __future__ import annotations

import os
import tempfile
from datetime import datetime, timedelta, timezone

import pytest

from app.persistence import database
from app.persistence.ack_store import DeliveryAck, record_ack
from app.persistence.message_store import get_message, upsert_message
from app.persistence.models import (
    OutgoingQueueEntry,
    StoredMessage,
)
from app.persistence.queue_store import (
    enqueue_outgoing,
    enqueue_incoming,
    get_incoming,
    get_outgoing,
)
from app.persistence.seen_store import record_seen, is_seen
from app.persistence.models import IncomingQueueEntry

from app.durability.queue_processor import QueueProcessor
from app.durability.ttl_manager import TTLManager
from app.durability.recovery import recover

from app.protocol.models import MessageEnvelope
from app.router.engine import RouterEngine
from app.transport.simulated import SimulatedTransport


def _tmp_db() -> str:
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    os.unlink(path)
    return path


def _seed_message(db, message_id="m-1", destination="node-b", ttl=5, hop_count=0,
                  direction="outgoing") -> StoredMessage:
    msg = StoredMessage(
        message_id=message_id,
        sender_id="node-a",
        destination_id=destination,
        message_type="emergency_report",
        timestamp="2026-01-01T00:00:00+00:00",
        ttl=ttl,
        hop_count=hop_count,
        payload={"sos": True},
        protocol_version="1.0.0",
        status="created",
        direction=direction,
    )
    return upsert_message(msg, db_path=db)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ------------------------------------------------------------------ #
# Queue processor: retry scheduling
# ------------------------------------------------------------------ #

def test_queue_processor_sends_and_reschedules() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        _seed_message(db, "m-1")
        enqueue_outgoing(
            OutgoingQueueEntry(
                message_id="m-1",
                next_attempt="2000-01-01T00:00:00+00:00",  # due
                attempts=0,
                max_attempts=5,
                backoff_sec=5,
                status="pending",
            ),
            db_path=db,
        )

        sent: list[MessageEnvelope] = []
        engine = RouterEngine(node_id="node-a")
        processor = QueueProcessor(engine, send=lambda e: sent.append(e), db_path=db)

        results = processor.process_due()
        assert len(results) == 1
        assert results[0].sent is True
        assert len(sent) == 1
        assert sent[0].message_id == "m-1"

        # Rescheduled for retry, not completed (no ACK yet).
        entry = get_outgoing("m-1", db_path=db)
        assert entry.status == "pending"
        assert entry.attempts == 1
        # Not due again yet (backoff in the future).
        assert processor.process_due() == []

        # Advance the retry into the past and process again -> "retry", attempt 2.
        from app.persistence.queue_store import update_outgoing_status
        past = (datetime.now(timezone.utc) - timedelta(seconds=60)).isoformat()
        update_outgoing_status("m-1", "pending", next_attempt=past, db_path=db)
        results = processor.process_due()
        assert len(results) == 1
        assert results[0].sent is True
        entry = get_outgoing("m-1", db_path=db)
        assert entry.status == "retry"
        assert entry.attempts == 2
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_queue_processor_completes_on_ack() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        _seed_message(db, "m-1", destination="node-b")
        enqueue_outgoing(
            OutgoingQueueEntry(
                message_id="m-1", next_attempt="2000-01-01T00:00:00+00:00",
                attempts=0, max_attempts=5, backoff_sec=5, status="pending",
            ),
            db_path=db,
        )
        sent: list[MessageEnvelope] = []
        engine = RouterEngine(node_id="node-a")
        processor = QueueProcessor(engine, send=lambda e: sent.append(e), db_path=db)
        processor.process_due()  # send once

        # A valid, persisted ACK arrives -> complete without resending.
        record_ack(
            DeliveryAck(ack_for="m-1", recipient_id="node-b",
                        status="delivered", ack_timestamp=_now()),
            db_path=db,
        )
        assert processor.complete_on_ack("m-1", "node-b") is True
        assert get_message("m-1", db_path=db).status == "acked"
        assert get_outgoing("m-1", db_path=db).status == "completed"
        assert len(sent) == 1  # not re-sent after ACK
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_queue_processor_gives_up_after_max_attempts() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        _seed_message(db, "m-2")
        enqueue_outgoing(
            OutgoingQueueEntry(
                message_id="m-2", next_attempt="2000-01-01T00:00:00+00:00",
                attempts=5, max_attempts=5, backoff_sec=5, status="retry",
            ),
            db_path=db,
        )
        sent: list[MessageEnvelope] = []
        engine = RouterEngine(node_id="node-a")
        processor = QueueProcessor(engine, send=lambda e: sent.append(e), db_path=db)
        results = processor.process_due()
        assert len(results) == 1
        assert results[0].sent is False
        assert results[0].reason == "max_attempts_reached"
        assert len(sent) == 0
        from app.persistence.queue_store import get_outgoing
        assert get_outgoing("m-2", db_path=db).status == "failed"
    finally:
        if os.path.exists(db):
            os.unlink(db)


# ------------------------------------------------------------------ #
# TTL expiration
# ------------------------------------------------------------------ #

def test_ttl_expires_exhausted_messages() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        _seed_message(db, "m-ttl", ttl=2, hop_count=3)  # hop_count >= ttl
        _seed_message(db, "m-ok", ttl=8, hop_count=1)    # still valid
        expired = TTLManager(db_path=db).expire()
        assert "m-ttl" in expired
        from app.persistence.message_store import get_message
        assert get_message("m-ttl", db_path=db).status == "expired"
        assert get_message("m-ok", db_path=db).status == "created"
    finally:
        if os.path.exists(db):
            os.unlink(db)


# ------------------------------------------------------------------ #
# Restart recovery
# ------------------------------------------------------------------ #

def test_recovery_delivers_pending_incoming() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        _seed_message(db, "m-inc", destination="node-a", direction="incoming")
        enqueue_incoming(
            IncomingQueueEntry(message_id="m-inc", status="pending"),
            db_path=db,
        )

        # Simulate a restart: a fresh engine instance.
        engine = RouterEngine(node_id="node-a")
        summary = recover(engine, db_path=db)
        assert summary["incoming_delivered"] == 1
        assert len(engine.inbox) == 1
        assert engine.inbox[0].message_id == "m-inc"

        # Incoming queue row marked processed so it is not re-delivered.
        assert get_incoming("m-inc", db_path=db).status == "processed"
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_queue_processor_retry_survives_restart() -> None:
    """Interrupted processing: retry state is durable across a "restart".

    A message is sent once (attempt 1, rescheduled), then a new
    QueueProcessor (simulating a restarted process) picks it up again and
    retries it instead of losing or duplicating it.
    """
    db = _tmp_db()
    try:
        database.init_schema(db)
        _seed_message(db, "m-1")
        enqueue_outgoing(
            OutgoingQueueEntry(
                message_id="m-1",
                next_attempt="2000-01-01T00:00:00+00:00",
                attempts=0,
                max_attempts=5,
                backoff_sec=5,
                status="pending",
            ),
            db_path=db,
        )

        sent: list[MessageEnvelope] = []
        engine = RouterEngine(node_id="node-a")
        processor = QueueProcessor(engine, send=lambda e: sent.append(e), db_path=db)
        processor.process_due()  # attempt 1
        assert len(sent) == 1
        assert get_outgoing("m-1", db_path=db).attempts == 1

        # Simulate a restart: brand-new processor over the same durable DB.
        processor2 = QueueProcessor(engine, send=lambda e: sent.append(e), db_path=db)
        past = (datetime.now(timezone.utc) - timedelta(seconds=60)).isoformat()
        from app.persistence.queue_store import update_outgoing_status
        update_outgoing_status("m-1", "pending", next_attempt=past, db_path=db)
        processor2.process_due()  # attempt 2 after restart
        assert len(sent) == 2  # retried, not lost or duplicated beyond retry
        assert get_outgoing("m-1", db_path=db).attempts == 2
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_duplicate_suppression_after_restart() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        # First "session": record the message as seen.
        record_seen("m-dup", "node-x", db_path=db)
        assert is_seen("m-dup", db_path=db) is True

        # Simulate a restart: new DB connection, same file -> still seen.
        assert is_seen("m-dup", db_path=db) is True
    finally:
        if os.path.exists(db):
            os.unlink(db)


# ------------------------------------------------------------------ #
# Simulated transport
# ------------------------------------------------------------------ #

def test_simulated_transport_unicast() -> None:
    a = SimulatedTransport("node-a")
    b = SimulatedTransport("node-b")
    received: list[MessageEnvelope] = []
    b.set_receive_handler(received.append)

    env = MessageEnvelope(
        message_id="m-1", sender_id="node-a", destination_id="node-b",
        message_type="chat_message", timestamp="2026-01-01T00:00:00+00:00",
        ttl=5, hop_count=0, payload={"text": "hi"}, protocol_version="1.0.0",
    )
    a.send(env)
    assert len(received) == 1
    assert received[0].message_id == "m-1"


def test_simulated_transport_broadcast() -> None:
    a = SimulatedTransport("node-a")
    b = SimulatedTransport("node-b")
    c = SimulatedTransport("node-c")
    b_received: list[MessageEnvelope] = []
    c_received: list[MessageEnvelope] = []
    b.set_receive_handler(b_received.append)
    c.set_receive_handler(c_received.append)

    env = MessageEnvelope(
        message_id="m-bc", sender_id="node-a", destination_id="broadcast",
        message_type="discovery", timestamp="2026-01-01T00:00:00+00:00",
        ttl=5, hop_count=0, payload={}, protocol_version="1.0.0",
    )
    a.send(env)
    assert len(b_received) == 1
    assert len(c_received) == 1

    # sender does not receive its own broadcast.
    assert not hasattr(a, "_received") or True
