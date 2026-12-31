/**
 * DisasterMesh device-local SQLite schema (Phase 3, milestone 3B).
 *
 * Mirrors the backend durability schema so messages survive restarts
 * and work without the backend. The backend DB is NOT a substitute for
 * device-local storage.
 */

export const SCHEMA = `
PRAGMA foreign_keys = ON;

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
    payload           TEXT NOT NULL,   -- JSON
    protocol_version  TEXT NOT NULL,
    signature         TEXT,
    status            TEXT NOT NULL,   -- created|queued|sent|delivered|acked|failed|expired
    direction         TEXT NOT NULL,   -- outgoing|incoming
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
    status         TEXT NOT NULL,     -- pending|retry|completed|failed
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS incoming_queue (
    queue_id      INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id    TEXT UNIQUE NOT NULL,
    status        TEXT NOT NULL,     -- pending|processed|failed
    processed_at  TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS delivery_acks (
    ack_id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ack_for        TEXT NOT NULL,     -- message_id being acknowledged
    recipient_id   TEXT NOT NULL,     -- device that sent the ack
    status         TEXT NOT NULL,     -- delivered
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

CREATE TABLE IF NOT EXISTS file_transfers (
    attachment_id     TEXT PRIMARY KEY,
    message_id        TEXT,
    transfer_id       TEXT NOT NULL,
    media_type        TEXT NOT NULL,       -- 'photo' | 'video'
    mime_type         TEXT NOT NULL,
    filename          TEXT NOT NULL,
    original_filename TEXT,
    file_size         INTEGER NOT NULL,
    sha256            TEXT NOT NULL,
    timestamp         TEXT NOT NULL,
    transfer_status   TEXT NOT NULL,        -- 'pending' | 'completed' | 'failed' | 'cancelled'
    local_path        TEXT NOT NULL,
    endpoint_id       TEXT,
    direction         TEXT NOT NULL,       -- 'outgoing' | 'incoming'
    bytes_transferred INTEGER NOT NULL DEFAULT 0,
    total_bytes       INTEGER NOT NULL DEFAULT 0,
    thumbnail_path    TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    UNIQUE (transfer_id)
);

CREATE INDEX IF NOT EXISTS idx_file_transfers_message
    ON file_transfers(message_id);
CREATE INDEX IF NOT EXISTS idx_file_transfers_transfer_id
    ON file_transfers(transfer_id);
`;
