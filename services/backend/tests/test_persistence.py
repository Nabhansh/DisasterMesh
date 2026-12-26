"""Tests for the SQLite persistence layer (Phase 2).

These tests use a throwaway database file (``:memory:``-style via a temp path)
so they never touch the real ``disastermesh.db``. They verify that messages,
queues, acks, device info, and seen ids are durably stored and retrievable.
"""

from __future__ import annotations

import os
import tempfile

from app.persistence import (
    ack_store,
    database,
    device_store,
    message_store,
    queue_store,
    seen_store,
)
from app.persistence.models import (
    DeliveryAck,
    DeviceInfo,
    IncomingQueueEntry,
    OutgoingQueueEntry,
    StoredMessage,
)


def _tmp_db() -> str:
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    os.unlink(path)
    return path


def test_init_schema_creates_tables() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        # All expected tables should exist.
        with database.transaction(db) as conn:
            tables = {
                r["name"]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
        for expected in (
            "devices",
            "messages",
            "outgoing_queue",
            "incoming_queue",
            "delivery_acks",
            "seen_message_ids",
        ):
            assert expected in tables, f"missing table {expected}"
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_message_round_trip() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        msg = StoredMessage(
            message_id="m-1",
            sender_id="node-a",
            destination_id="node-b",
            message_type="emergency_report",
            timestamp="2026-01-01T00:00:00+00:00",
            ttl=5,
            hop_count=0,
            payload={"sos": True},
            protocol_version="1.0.0",
            status="created",
            direction="outgoing",
        )
        stored = message_store.upsert_message(msg, db_path=db)
        assert stored.message_id == "m-1"
        assert stored.created_at is not None
        assert stored.updated_at is not None

        fetched = message_store.get_message("m-1", db_path=db)
        assert fetched is not None
        assert fetched.message_id == "m-1"
        assert fetched.payload == {"sos": True}
        assert fetched.status == "created"

        # Envelope dict is JSON Schema shaped.
        env = fetched.to_envelope_dict()
        assert env["message_id"] == "m-1"
        assert env["protocol_version"] == "1.0.0"
        assert "signature" not in env
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_message_update_status() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        message_store.upsert_message(
            StoredMessage(
                message_id="m-2", sender_id="a", destination_id="b",
                message_type="chat_message", timestamp="2026-01-01T00:00:00+00:00",
                ttl=5, hop_count=0, payload={}, protocol_version="1.0.0",
                status="created", direction="outgoing",
            ),
            db_path=db,
        )
        assert message_store.update_status("m-2", "acked", db_path=db) is True
        assert message_store.get_message("m-2", db_path=db).status == "acked"
        assert message_store.update_status("nope", "acked", db_path=db) is False
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_outgoing_queue_due() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        # Queue entries reference the messages table (FK), so seed messages first.
        message_store.upsert_message(
            StoredMessage(
                message_id="m-q1", sender_id="a", destination_id="b",
                message_type="chat_message", timestamp="2026-01-01T00:00:00+00:00",
                ttl=5, hop_count=0, payload={}, protocol_version="1.0.0",
                status="created", direction="outgoing",
            ),
            db_path=db,
        )
        message_store.upsert_message(
            StoredMessage(
                message_id="m-q2", sender_id="a", destination_id="b",
                message_type="chat_message", timestamp="2026-01-01T00:00:00+00:00",
                ttl=5, hop_count=0, payload={}, protocol_version="1.0.0",
                status="created", direction="outgoing",
            ),
            db_path=db,
        )
        # A due entry (next_attempt in the past).
        queue_store.enqueue_outgoing(
            OutgoingQueueEntry(
                message_id="m-q1", next_attempt="2000-01-01T00:00:00+00:00",
                attempts=0, status="pending",
            ),
            db_path=db,
        )
        # A future entry (not yet due).
        queue_store.enqueue_outgoing(
            OutgoingQueueEntry(
                message_id="m-q2", next_attempt="9999-01-01T00:00:00+00:00",
                attempts=0, status="pending",
            ),
            db_path=db,
        )
        due = queue_store.list_due_outgoing(db_path=db)
        ids = {e.message_id for e in due}
        assert "m-q1" in ids
        assert "m-q2" not in ids
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_incoming_queue_processed() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        message_store.upsert_message(
            StoredMessage(
                message_id="m-inc1", sender_id="a", destination_id="b",
                message_type="chat_message", timestamp="2026-01-01T00:00:00+00:00",
                ttl=5, hop_count=0, payload={}, protocol_version="1.0.0",
                status="created", direction="incoming",
            ),
            db_path=db,
        )
        queue_store.enqueue_incoming(
            IncomingQueueEntry(message_id="m-inc1", status="pending"),
            db_path=db,
        )
        assert queue_store.get_incoming("m-inc1", db_path=db).status == "pending"
        assert queue_store.mark_incoming_processed("m-inc1", db_path=db) is True
        assert queue_store.get_incoming("m-inc1", db_path=db).status == "processed"
        assert queue_store.mark_incoming_processed("nope", db_path=db) is False
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_ack_persistence() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        ack = DeliveryAck(
            ack_for="m-ack", recipient_id="node-b",
            status="delivered", ack_timestamp="2026-01-01T00:00:00+00:00",
        )
        stored = ack_store.record_ack(ack, db_path=db)
        assert ack_store.is_acknowledged("m-ack", "node-b", db_path=db) is True
        assert ack_store.is_acknowledged("m-ack", "other", db_path=db) is False
        assert ack_store.is_acknowledged("nope", "node-b", db_path=db) is False
        fetched = ack_store.get_ack("m-ack", "node-b", db_path=db)
        assert fetched is not None
        assert fetched.status == "delivered"
        assert len(ack_store.list_acks_for("m-ack", db_path=db)) == 1
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_seen_message_ids_across_restart() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        assert seen_store.is_seen("m-seen", db_path=db) is False
        seen_store.record_seen("m-seen", "node-a", db_path=db)
        assert seen_store.is_seen("m-seen", db_path=db) is True
        # Idempotent re-record.
        seen_store.record_seen("m-seen", "node-a", db_path=db)
        assert seen_store.count_seen(db_path=db) == 1
    finally:
        if os.path.exists(db):
            os.unlink(db)


def test_device_info() -> None:
    db = _tmp_db()
    try:
        database.init_schema(db)
        dev = DeviceInfo(
            device_id="dev-1", device_name="Phone A", platform="android",
        )
        stored = device_store.upsert_device(dev, db_path=db)
        assert stored.device_id == "dev-1"
        assert stored.created_at is not None
        fetched = device_store.get_device("dev-1", db_path=db)
        assert fetched is not None
        assert fetched.device_name == "Phone A"
        assert device_store.get_device("nope", db_path=db) is None
    finally:
        if os.path.exists(db):
            os.unlink(db)
