"""SQLite connection management for durable offline messaging.

All Phase 2 durable state (messages, queues, acks, device info, seen ids)
lives in a single SQLite database so that messages survive application
restarts. The Phase 1 ``RouterEngine`` is left untouched; this persistence
layer sits beside it and is wired into the API routes.

The database file lives in the backend working directory by default
(``disastermesh.db``) and can be overridden via the ``DISASTERMESH_DB`` env
var. No secrets are stored here.
"""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from typing import Iterator

# Default database file, overridable via environment. Kept out of git via
# .gitignore (*.db).
DEFAULT_DB_PATH = os.environ.get("DISASTERMESH_DB", "disastermesh.db")


def get_connection(db_path: str = DEFAULT_DB_PATH) -> sqlite3.Connection:
    """Open a SQLite connection with sane defaults.

    - ``row_factory = sqlite3.Row`` so rows are accessible by column name.
    - ``foreign_keys = ON`` so referential integrity is enforced.
    - ``timeout`` so concurrent readers/writers don't fail spuriously.
    """
    conn = sqlite3.connect(db_path, timeout=30.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


@contextmanager
def transaction(db_path: str = DEFAULT_DB_PATH) -> Iterator[sqlite3.Connection]:
    """Context manager yielding a connection inside an explicit transaction.

    Commits on success, rolls back on exception. The connection is always
    closed when the block exits.
    """
    conn = get_connection(db_path)
    try:
        conn.execute("BEGIN")
        yield conn
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()


def init_schema(db_path: str = DEFAULT_DB_PATH) -> None:
    """Create all Phase 2 durability tables if they do not yet exist.

    Idempotent — safe to run on every startup (migrations are additive only).

    Note: uses a plain connection rather than ``transaction()`` because
    ``executescript`` implicitly commits any pending transaction, which would
    otherwise make the following explicit COMMIT/ROLLBACK fail with "no
    transaction is active" under ``isolation_level=None``.
    """
    conn = get_connection(db_path)
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS devices (
                device_id     TEXT PRIMARY KEY,
                device_name   TEXT,
                platform      TEXT,
                created_at    TEXT NOT NULL,
                updated_at    TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
                message_id        TEXT PRIMARY KEY,
                sender_id         TEXT NOT NULL,
                destination_id    TEXT NOT NULL,
                message_type      TEXT NOT NULL,
                timestamp         TEXT NOT NULL,
                ttl               INTEGER NOT NULL,
                hop_count         INTEGER NOT NULL,
                payload           TEXT NOT NULL,          -- JSON
                protocol_version  TEXT NOT NULL,
                signature         TEXT,
                status            TEXT NOT NULL,          -- created|queued|sent|delivered|acked|failed|expired
                direction         TEXT NOT NULL,          -- outgoing|incoming
                created_at        TEXT NOT NULL,
                updated_at        TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS outgoing_queue (
                queue_id       INTEGER PRIMARY KEY AUTOINCREMENT,
                message_id     TEXT UNIQUE NOT NULL,
                next_attempt   TEXT NOT NULL,
                attempts       INTEGER NOT NULL DEFAULT 0,
                max_attempts   INTEGER NOT NULL DEFAULT 5,
                backoff_sec    INTEGER NOT NULL DEFAULT 5,
                status         TEXT NOT NULL,            -- pending|retry|completed|failed
                created_at     TEXT NOT NULL,
                updated_at     TEXT NOT NULL,
                FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS incoming_queue (
                queue_id      INTEGER PRIMARY KEY AUTOINCREMENT,
                message_id    TEXT UNIQUE NOT NULL,
                status        TEXT NOT NULL,              -- pending|processed|failed
                processed_at  TEXT,
                created_at    TEXT NOT NULL,
                updated_at    TEXT NOT NULL,
                FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS delivery_acks (
                ack_id         INTEGER PRIMARY KEY AUTOINCREMENT,
                ack_for        TEXT NOT NULL,              -- message_id being acknowledged
                recipient_id   TEXT NOT NULL,              -- node that sent the ack
                status         TEXT NOT NULL,              -- delivered
                ack_timestamp  TEXT NOT NULL,
                created_at     TEXT NOT NULL,
                UNIQUE (ack_for, recipient_id)
            );

            CREATE TABLE IF NOT EXISTS seen_message_ids (
                message_id  TEXT PRIMARY KEY,
                first_seen  TEXT NOT NULL,
                source_node TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_messages_status_direction
                ON messages(status, direction);
            CREATE INDEX IF NOT EXISTS idx_messages_destination
                ON messages(destination_id);
            CREATE INDEX IF NOT EXISTS idx_outgoing_next_attempt
                ON outgoing_queue(next_attempt) WHERE status IN ('pending','retry');
            CREATE INDEX IF NOT EXISTS idx_incoming_status
                ON incoming_queue(status);
            CREATE INDEX IF NOT EXISTS idx_acks_ack_for
                ON delivery_acks(ack_for);
        """
        )
    finally:
        conn.close()
