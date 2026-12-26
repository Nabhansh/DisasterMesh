"""REST endpoints for messages, inbox, and acknowledgements.

Endpoints:
  POST   /api/messages          originate a new message
  POST   /api/messages/receive  receive (route) an inbound envelope
  GET    /api/inbox             list this node's inbox
  POST   /api/ack               send an acknowledgement
  GET    /api/ack/pending       list delivery states awaiting acknowledgement
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from app.protocol.models import MessageEnvelope
from app.protocol.validator import ProtocolError, validate_envelope
from app.router.engine import RouterEngine

# A single engine instance per backend process (this node). In production this
# would be wired to a real node identity and persistent store.
router = APIRouter(tags=["messages"])

BACKEND_NODE_ID = "backend-node-1"
engine = RouterEngine(node_id=BACKEND_NODE_ID, ttl_default=8)


@router.post("/messages", status_code=201)
async def originate_message(payload: dict[str, Any]) -> dict[str, Any]:
    """Originate a new message from this backend node."""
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
        return {"status": "originated", "envelope": envelope.to_dict()}
    except Exception as exc:  # pragma: no cover - defensive
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/messages/receive")
async def receive_message(raw: dict[str, Any]) -> dict[str, Any]:
    """Receive and route an inbound envelope (validate + route)."""
    try:
        validate_envelope(raw)
    except ProtocolError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    envelope = MessageEnvelope.from_dict(raw)
    decision = engine.receive(envelope)

    response: dict[str, Any] = {
        "status": decision.reason,
        "forwarded": decision.forwarded,
    }
    if decision.envelope is not None:
        response["envelope"] = decision.envelope.to_dict()
    if decision.ack_envelope is not None:
        response["ack_envelope"] = decision.ack_envelope.to_dict()
    return response


@router.get("/inbox")
async def list_inbox() -> dict[str, Any]:
    """List this node's delivered inbox."""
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
    return {"status": "ack_sent", "ack_envelope": ack.to_dict()}


@router.get("/ack/pending")
async def list_pending_acks() -> dict[str, Any]:
    """List delivery states awaiting acknowledgement (for retry handling)."""
    return {
        "node_id": BACKEND_NODE_ID,
        "pending": [
            {
                "message_id": s.message_id,
                "recipient_id": s.recipient_id,
                "attempts": s.attempts,
                "last_attempt": s.last_attempt_timestamp,
            }
            for s in engine.pending_acks()
        ],
    }
