"""REST endpoints for messages, inbox, and acknowledgements.

Endpoints:
  POST   /api/messages          originate a new message (persisted + queued)
  POST   /api/messages/receive  receive (route) an inbound envelope
  GET    /api/inbox             list this node's inbox
  POST   /api/ack               send an acknowledgement
  GET    /api/ack/pending       list delivery states awaiting acknowledgement

Phase 2 durability: every message that is originated or received is persisted
to SQLite *before* being handed to the ``RouterEngine``, so it survives
application restarts. Outgoing messages are enqueued for durable delivery with
retry scheduling; acknowledgements are persisted so a message is never
considered delivered without a valid, persisted ACK.

The Phase 1 ``RouterEngine`` is left untouched.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException

from app.durability.queue_processor import QueueProcessor
from app.persistence import database
from app.persistence.ack_store import DeliveryAck, is_acknowledged, record_ack
from app.persistence.message_store import upsert_message, get_message
from app.persistence.models import IncomingQueueEntry, OutgoingQueueEntry, StoredMessage
from app.persistence.queue_store import enqueue_outgoing, enqueue_incoming
from app.persistence.seen_store import is_seen, record_seen
from app.protocol.models import MessageEnvelope
from app.protocol.validator import ProtocolError, validate_envelope
from app.router.engine import MessageType, RouterEngine
from app.transport.simulated import SimulatedTransport

# Default database path, shared with the persistence layer.
DB_PATH = database.DEFAULT_DB_PATH

# Ensure the durability schema exists at startup.
database.init_schema(db_path=DB_PATH)

# A single engine instance per backend process (this node). In production this
# would be wired to a real node identity and persistent store.
router = APIRouter(tags=["messages"])

BACKEND_NODE_ID = "backend-node-1"
engine = RouterEngine(node_id=BACKEND_NODE_ID, ttl_default=8)

# Simulated transport adapter (same-process message bus; explicitly NOT real
# BLE/Wi-Fi Direct). Wired to the engine for inbound delivery; outbound
# delivery is driven by the queue processor for durable retry.
transport = SimulatedTransport(BACKEND_NODE_ID)
transport.set_receive_handler(engine.receive)

# Durable outgoing queue processor with retry scheduling.
queue_processor = QueueProcessor(engine, send=transport.send, db_path=DB_PATH)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _stored_message_from_envelope(
    envelope: MessageEnvelope, direction: str, status: str = "created"
) -> StoredMessage:
    return StoredMessage(
        message_id=envelope.message_id,
        sender_id=envelope.sender_id,
        destination_id=envelope.destination_id,
        message_type=envelope.message_type,
        timestamp=envelope.timestamp,
        ttl=envelope.ttl,
        hop_count=envelope.hop_count,
        payload=envelope.payload,
        protocol_version=envelope.protocol_version,
        signature=envelope.signature,
        status=status,
        direction=direction,
    )


def _enqueue_outgoing(envelope: MessageEnvelope, status: str = "pending") -> None:
    upsert_message(
        _stored_message_from_envelope(envelope, direction="outgoing", status=status),
        db_path=DB_PATH,
    )
    enqueue_outgoing(
        OutgoingQueueEntry(
            message_id=envelope.message_id,
            next_attempt=_now(),
            attempts=0,
            max_attempts=5,
            backoff_sec=5,
            status=status,
        ),
        db_path=DB_PATH,
    )


@router.post("/messages", status_code=201)
async def originate_message(payload: dict[str, Any]) -> dict[str, Any]:
    """Originate a new message from this backend node.

    The message is persisted durably and enqueued for delivery before being
    returned, so it survives a restart.
    """
    try:
        message_type = payload.get("message_type", "chat_message")
        destination = payload.get("destination_id", "broadcast")
        message_payload = payload.get("payload", {})
        ttl = payload.get("ttl")
        envelope = engine.originate(
            sender_id=BACKEND_NODE_ID,
            destination_id=destination,
            message_type=message_type,
            payload=message_payload,
            ttl=ttl,
        )
    except Exception as exc:  # pragma: no cover - defensive
        raise HTTPException(status_code=400, detail=str(exc))

    # Record as seen (we originated it) and persist + enqueue for delivery.
    record_seen(envelope.message_id, BACKEND_NODE_ID, db_path=DB_PATH)
    _enqueue_outgoing(envelope, status="queued")
    return {"status": "originated", "envelope": envelope.to_dict()}


@router.post("/messages/receive")
async def receive_message(raw: dict[str, Any]) -> dict[str, Any]:
    """Receive and route an inbound envelope (validate, deduplicate, persist)."""
    try:
        validate_envelope(raw)
    except ProtocolError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    envelope = MessageEnvelope.from_dict(raw)

    # Duplicate suppression that survives restarts (durable seen store).
    if is_seen(envelope.message_id, db_path=DB_PATH):
        return {"status": "duplicate", "forwarded": False}
    record_seen(envelope.message_id, BACKEND_NODE_ID, db_path=DB_PATH)

    # Persist the incoming message durably before routing.
    upsert_message(
        _stored_message_from_envelope(envelope, direction="incoming", status="received"),
        db_path=DB_PATH,
    )
    enqueue_incoming(
        IncomingQueueEntry(message_id=envelope.message_id, status="pending"),
        db_path=DB_PATH,
    )

    decision = engine.receive(envelope)

    response: dict[str, Any] = {
        "status": decision.reason,
        "forwarded": decision.forwarded,
    }
    if decision.envelope is not None:
        response["envelope"] = decision.envelope.to_dict()

    # Local delivery of a non-ack message: generate + persist an ack to send
    # back to the sender (durably enqueued for delivery with retry).
    if decision.ack_envelope is not None:
        ack = decision.ack_envelope
        _enqueue_outgoing(ack, status="queued")
        response["ack_envelope"] = ack.to_dict()

    # Inbound acknowledgement: persist it and mark our outgoing as completed.
    # A message is never considered delivered without a valid, persisted ACK.
    if envelope.message_type == MessageType.ACK:
        ack_for = (envelope.payload or {}).get("ack_for")
        if ack_for:
            record_ack(
                DeliveryAck(
                    ack_for=ack_for,
                    recipient_id=envelope.sender_id,
                    status="delivered",
                    ack_timestamp=envelope.timestamp,
                ),
                db_path=DB_PATH,
            )
            queue_processor.complete_on_ack(ack_for, envelope.sender_id)

    return response


@router.get("/inbox")
async def list_inbox() -> dict[str, Any]:
    """List this node's delivered inbox (from the routing engine)."""
    return {
        "node_id": BACKEND_NODE_ID,
        "count": len(engine.inbox),
        "messages": [e.to_dict() for e in engine.inbox],
    }


@router.post("/ack")
async def send_ack(payload: dict[str, Any]) -> dict[str, Any]:
    """Send an acknowledgement for a received message (by message_id)."""
    message_id = payload.get("message_id")
    sender_id = payload.get("sender_id", BACKEND_NODE_ID)
    if not message_id:
        raise HTTPException(status_code=400, detail="message_id required")

    # Find the original in inbox to build a proper ack.
    original = next((e for e in engine.inbox if e.message_id == message_id), None)
    if original is None:
        raise HTTPException(status_code=404, detail="original message not found in inbox")

    ack = engine.send_ack(original)
    # Persist + durably enqueue the ack for delivery with retry.
    _enqueue_outgoing(ack, status="queued")
    return {"status": "ack_sent", "ack_envelope": ack.to_dict()}


@router.get("/ack/pending")
async def list_pending_acks() -> dict[str, Any]:
    """List delivery states awaiting acknowledgement (for retry handling)."""
    pending = []
    for s in engine.pending_acks():
        pending.append(
            {
                "message_id": s.message_id,
                "recipient_id": s.recipient_id,
                "attempts": s.attempts,
                "last_attempt": s.last_attempt_timestamp,
                "acknowledged": is_acknowledged(s.message_id, s.recipient_id, db_path=DB_PATH),
            }
        )
    return {
        "node_id": BACKEND_NODE_ID,
        "pending": pending,
    }
