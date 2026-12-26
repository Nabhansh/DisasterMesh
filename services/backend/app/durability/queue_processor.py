"""Durable outgoing queue processor with retry scheduling (Phase 2).

Picks up due outgoing queue entries, hands them to the transport for delivery,
and schedules retries with exponential backoff. A message is only marked
completed when a valid, persisted acknowledgement arrives -- never merely when
it is sent. The Phase 1 ``RouterEngine`` is not modified.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable, List

from app.persistence.database import DEFAULT_DB_PATH
from app.persistence.message_store import (
    get_message,
    update_status as update_message_status,
)
from app.persistence.models import OutgoingQueueEntry
from app.persistence.queue_store import (
    list_due_outgoing,
    update_outgoing_status,
)
from app.persistence.ack_store import is_acknowledged
from app.protocol.models import MessageEnvelope
from app.router.engine import RouterEngine


@dataclass
class SendResult:
    message_id: str
    sent: bool
    reason: str


class QueueProcessor:
    """Process the durable outgoing queue.

    Args:
        engine: local RouterEngine (used to record delivery attempts).
        send: callable(envelope) -> None that hands an envelope to a transport.
        db_path: SQLite database path.
        base_backoff_sec: initial retry delay in seconds.
        max_attempts: maximum delivery attempts before giving up.
    """

    def __init__(
        self,
        engine: RouterEngine,
        send: Callable[[MessageEnvelope], None],
        db_path: str = DEFAULT_DB_PATH,
        *,
        base_backoff_sec: int = 5,
        max_attempts: int = 5,
    ) -> None:
        self.engine = engine
        self.send = send
        self.db_path = db_path
        self.base_backoff_sec = base_backoff_sec
        self.max_attempts = max_attempts

    # ------------------------------------------------------------------ #
    # Public API
    # ------------------------------------------------------------------ #
    def process_due(self, limit: int = 100) -> List[SendResult]:
        """Send every due outgoing entry and reschedule retries."""
        results: List[SendResult] = []
        for entry in list_due_outgoing(limit=limit, db_path=self.db_path):
            results.append(self._process_entry(entry))
        return results

    def complete_on_ack(self, message_id: str, recipient_id: str) -> bool:
        """Called when a persisted ACK arrives: complete the outgoing entry.

        Returns True if the entry was marked completed.
        """
        if not is_acknowledged(message_id, recipient_id, db_path=self.db_path):
            return False
        update_message_status(message_id, "acked", db_path=self.db_path)
        return update_outgoing_status(message_id, "completed", db_path=self.db_path) is True

    # ------------------------------------------------------------------ #
    # Internals
    # ------------------------------------------------------------------ #
    def _process_entry(self, entry: OutgoingQueueEntry) -> SendResult:
        msg = get_message(entry.message_id, db_path=self.db_path)
        if msg is None:
            update_outgoing_status(entry.message_id, "failed", db_path=self.db_path)
            return SendResult(entry.message_id, False, "message_missing")

        # Already acknowledged -> nothing more to send.
        if is_acknowledged(
            entry.message_id, msg.destination_id, db_path=self.db_path
        ):
            update_message_status(entry.message_id, "acked", db_path=self.db_path)
            update_outgoing_status(entry.message_id, "completed", db_path=self.db_path)
            return SendResult(entry.message_id, True, "already_acked")

        if entry.attempts >= self.max_attempts:
            update_message_status(entry.message_id, "failed", db_path=self.db_path)
            update_outgoing_status(entry.message_id, "failed", db_path=self.db_path)
            return SendResult(entry.message_id, False, "max_attempts_reached")

        envelope = MessageEnvelope.from_dict(msg.to_envelope_dict())
        try:
            self.send(envelope)
        except Exception:
            # A transport failure is still an attempt to be retried.
            pass

        self.engine.record_delivery_attempt(entry.message_id, msg.destination_id)

        attempts = entry.attempts + 1
        delay = self.base_backoff_sec if entry.attempts == 0 else entry.backoff_sec
        next_attempt = (datetime.now(timezone.utc) + timedelta(seconds=delay)).isoformat()
        backoff = min(entry.backoff_sec * 2, 300)
        status = "retry" if attempts > 1 else "pending"

        update_outgoing_status(
            entry.message_id,
            status,
            next_attempt=next_attempt,
            attempts=attempts,
            backoff_sec=backoff,
            db_path=self.db_path,
        )
        return SendResult(entry.message_id, True, "sent")
