"""Recovery of durable state after application restart (Phase 2).

On start-up, re-hydrates durable state back into the running node so that
incoming messages pending at crash time are redelivered to the local inbox and
outstanding outgoing messages remain scheduled. The Phase 1 ``RouterEngine``
is not modified; duplicate suppression across restarts is enforced by the
``seen_message_ids`` store consulted on the receive path.
"""

from __future__ import annotations

from typing import Any, Dict

from app.persistence.database import DEFAULT_DB_PATH
from app.persistence.message_store import get_message
from app.persistence.queue_store import list_pending_incoming, mark_incoming_processed
from app.protocol.models import MessageEnvelope
from app.router.engine import RouterEngine


def recover(engine: RouterEngine, db_path: str = DEFAULT_DB_PATH) -> Dict[str, Any]:
    """Re-hydrate durable state into the running engine.

    Pending incoming messages are delivered to the engine inbox and marked
    processed so they are not re-delivered after the next restart. Outstanding
    outgoing queue entries are left in place for the queue processor.

    Returns a summary dict with recovery counts.
    """
    incoming_delivered = 0
    for entry in list_pending_incoming(db_path=db_path):
        msg = get_message(entry.message_id, db_path=db_path)
        if msg is None:
            # Message row gone; mark the queue row processed to avoid a stall.
            mark_incoming_processed(entry.message_id, db_path=db_path)
            continue
        envelope = MessageEnvelope.from_dict(msg.to_envelope_dict())
        engine.inbox.append(envelope)
        mark_incoming_processed(entry.message_id, db_path=db_path)
        incoming_delivered += 1

    # Count outgoing entries still awaiting delivery (pending/retry).
    from app.persistence.queue_store import list_due_outgoing

    outstanding_outgoing = len(list_due_outgoing(limit=10000, db_path=db_path))

    return {
        "incoming_delivered": incoming_delivered,
        "outstanding_outgoing": outstanding_outgoing,
    }
