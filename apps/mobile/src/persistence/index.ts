/**
 * DisasterMesh device-local SQLite persistence (Phase 3, milestone 3B).
 *
 * Provides durable storage for messages, outgoing/incoming queues, delivery
 * acknowledgements, device info, and seen message IDs. All writes happen
 * *before* a message is acknowledged, so a message is never considered
 * delivered without a valid, persisted record.
 *
 * Implemented on top of expo-sqlite. The module exports an init function that
 * runs the schema (schema.sql) and a set of DAO functions.
 */

import * as SQLite from 'expo-sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import { SCHEMA } from './schema';
import { generateDeviceId } from '../utils/ids';
import type {
  StoredMessage,
  OutgoingQueueEntry,
  IncomingQueueEntry,
  DeliveryAck,
  DeviceInfo,
  AttachmentMetadata,
} from '../types';

let db: SQLiteDatabase | null = null;

/** Path/name of the device-local database file. */
export const DB_NAME = 'disastermesh.db';

/** Initialize the database and run the schema. Idempotent. */
export async function initDb(): Promise<SQLiteDatabase> {
  if (db) return db;
  db = (await SQLite.openDatabaseAsync(DB_NAME)) as SQLiteDatabase;
  await db.execAsync(SCHEMA);
  // Safe migration: add Phase 2 columns to file_transfers if missing.
  await migrateFileTransfersTable(db);
  return db;
}

/**
 * Safe migration for file_transfers table Phase 2 columns.
 * Adds columns that may be missing in existing databases without data loss.
 */
async function migrateFileTransfersTable(database: SQLiteDatabase): Promise<void> {
  try {
    const cols = await database.getAllAsync<{ name: string }>(
      "PRAGMA table_info(file_transfers)"
    );
    const colNames = cols.map((c) => c.name);
    const migrations: { name: string; sql: string }[] = [
      { name: 'endpoint_id', sql: 'ALTER TABLE file_transfers ADD COLUMN endpoint_id TEXT' },
      { name: 'direction', sql: "ALTER TABLE file_transfers ADD COLUMN direction TEXT NOT NULL DEFAULT 'outgoing'" },
      { name: 'bytes_transferred', sql: 'ALTER TABLE file_transfers ADD COLUMN bytes_transferred INTEGER NOT NULL DEFAULT 0' },
      { name: 'total_bytes', sql: 'ALTER TABLE file_transfers ADD COLUMN total_bytes INTEGER NOT NULL DEFAULT 0' },
    ];
    for (const m of migrations) {
      if (!colNames.includes(m.name)) {
        await database.execAsync(m.sql);
      }
    }
  } catch (e) {
    console.warn('[persistence] migrateFileTransfersTable error:', e);
  }
}

export function getDb(): SQLiteDatabase {
  if (!db) throw new Error('Database not initialized. Call initDb() first.');
  return db;
}

export function closeDb(): Promise<void> {
  if (!db) return Promise.resolve();
  const d = db;
  db = null;
  return d.closeAsync();
}

// ------------------------------------------------------------------ //
// Messages
// ------------------------------------------------------------------ //

export async function upsertMessage(msg: StoredMessage): Promise<void> {
  const now = new Date().toISOString();
  const database = getDb();
  await database.runAsync(
    `INSERT INTO messages (
      message_id, sender_id, destination_id, message_type, timestamp,
      ttl, hop_count, payload, protocol_version, signature,
      status, direction, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, ?), ?)
    ON CONFLICT(message_id) DO UPDATE SET
      sender_id=excluded.sender_id,
      destination_id=excluded.destination_id,
      message_type=excluded.message_type,
      timestamp=excluded.timestamp,
      ttl=excluded.ttl,
      hop_count=excluded.hop_count,
      payload=excluded.payload,
      protocol_version=excluded.protocol_version,
      signature=excluded.signature,
      status=excluded.status,
      direction=excluded.direction,
      updated_at=excluded.updated_at`,
    [
      msg.message_id,
      msg.sender_id,
      msg.destination_id,
      msg.message_type,
      msg.timestamp,
      msg.ttl,
      msg.hop_count,
      JSON.stringify(msg.payload),
      msg.protocol_version,
      msg.signature ?? null,
      msg.status,
      msg.direction,
      msg.created_at ?? now,
      now,
      now,
    ]
  );
}

export async function getMessage(message_id: string): Promise<StoredMessage | null> {
  const database = getDb();
  const row = await database.getAllAsync<{
    message_id: string;
    sender_id: string;
    destination_id: string;
    message_type: string;
    timestamp: string;
    ttl: number;
    hop_count: number;
    payload: string;
    protocol_version: string;
    signature: string | null;
    status: string;
    direction: string;
    created_at: string;
    updated_at: string;
  }>('SELECT * FROM messages WHERE message_id = ?', [message_id]);
  if (row.length === 0) return null;
  const r = row[0];
  return {
    message_id: r.message_id,
    sender_id: r.sender_id,
    destination_id: r.destination_id,
    message_type: r.message_type as StoredMessage['message_type'],
    timestamp: r.timestamp,
    ttl: r.ttl,
    hop_count: r.hop_count,
    payload: JSON.parse(r.payload ?? '{}'),
    protocol_version: r.protocol_version,
    signature: r.signature ?? undefined,
    status: r.status as StoredMessage['status'],
    direction: r.direction as StoredMessage['direction'],
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export async function listMessages({
  status,
  direction,
  destination_id,
  limit = 200,
}: { status?: string; direction?: string; destination_id?: string; limit?: number } = {}): Promise<StoredMessage[]> {
  const database = getDb();
  let sql = 'SELECT * FROM messages';
  const params: (string | number)[] = [];
  const clauses: string[] = [];
  if (status) {
    clauses.push('status = ?');
    params.push(status);
  }
  if (direction) {
    clauses.push('direction = ?');
    params.push(direction);
  }
  if (destination_id) {
    clauses.push('destination_id = ?');
    params.push(destination_id);
  }
  if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ');
  sql += ' ORDER BY timestamp DESC LIMIT ?';
  params.push(limit);
  const rows = await database.getAllAsync(sql, params);
  return rows.map((r: any) => ({
    message_id: r.message_id,
    sender_id: r.sender_id,
    destination_id: r.destination_id,
    message_type: r.message_type,
    timestamp: r.timestamp,
    ttl: r.ttl,
    hop_count: r.hop_count,
    payload: JSON.parse(r.payload ?? '{}'),
    protocol_version: r.protocol_version,
    signature: r.signature ?? undefined,
    status: r.status,
    direction: r.direction,
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

export async function updateMessageStatus(
  message_id: string,
  status: string
): Promise<boolean> {
  const now = new Date().toISOString();
  const database = getDb();
  const result = await database.runAsync(
    'UPDATE messages SET status = ?, updated_at = ? WHERE message_id = ?',
    [status, now, message_id]
  );
  return (result.changes ?? 0) > 0;
}

export async function deleteMessage(message_id: string): Promise<boolean> {
  const database = getDb();
  const result = await database.runAsync(
    'DELETE FROM messages WHERE message_id = ?',
    [message_id]
  );
  return (result.changes ?? 0) > 0;
}

// ------------------------------------------------------------------ //
// Outgoing queue
// ------------------------------------------------------------------ //

export async function enqueueOutgoing(entry: OutgoingQueueEntry): Promise<void> {
  const now = new Date().toISOString();
  const database = getDb();
  await database.runAsync(
    `INSERT INTO outgoing_queue (
      message_id, next_attempt, attempts, max_attempts,
      backoff_sec, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, ?), ?)
    ON CONFLICT(message_id) DO UPDATE SET
      next_attempt=excluded.next_attempt,
      attempts=excluded.attempts,
      max_attempts=excluded.max_attempts,
      backoff_sec=excluded.backoff_sec,
      status=excluded.status,
      updated_at=excluded.updated_at`,
    [
      entry.message_id,
      entry.next_attempt,
      entry.attempts,
      entry.max_attempts,
      entry.backoff_sec,
      entry.status,
      entry.created_at ?? now,
      now,
      now,
    ]
  );
}

export async function getOutgoing(message_id: string): Promise<OutgoingQueueEntry | null> {
  const database = getDb();
  const row = await database.getAllAsync<{
    queue_id: number;
    message_id: string;
    next_attempt: string;
    attempts: number;
    max_attempts: number;
    backoff_sec: number;
    status: string;
    created_at: string;
    updated_at: string;
  }>('SELECT * FROM outgoing_queue WHERE message_id = ?', [message_id]);
  if (row.length === 0) return null;
  return row[0] as unknown as OutgoingQueueEntry;
}

export async function listDueOutgoing(limit = 100): Promise<OutgoingQueueEntry[]> {
  const now = new Date().toISOString();
  const database = getDb();
  const rows = await database.getAllAsync(
    `SELECT * FROM outgoing_queue
     WHERE status IN ('pending','retry') AND next_attempt <= ?
     ORDER BY next_attempt ASC LIMIT ?`,
    [now, limit]
  );
  return rows as unknown as OutgoingQueueEntry[];
}

export async function updateOutgoingStatus(
  message_id: string,
  status: string,
  opts: { next_attempt?: string; attempts?: number; backoff_sec?: number } = {}
): Promise<boolean> {
  const now = new Date().toISOString();
  const database = getDb();
  const sets = ['status = ?', 'updated_at = ?'];
  const params: (string | number)[] = [status, now];
  if (opts.next_attempt !== undefined) {
    sets.push('next_attempt = ?');
    params.push(opts.next_attempt);
  }
  if (opts.attempts !== undefined) {
    sets.push('attempts = ?');
    params.push(opts.attempts);
  }
  if (opts.backoff_sec !== undefined) {
    sets.push('backoff_sec = ?');
    params.push(opts.backoff_sec);
  }
  params.push(message_id);
  const result = await database.runAsync(
    `UPDATE outgoing_queue SET ${sets.join(', ')} WHERE message_id = ?`,
    params
  );
  return (result.changes ?? 0) > 0;
}

export async function deleteOutgoing(message_id: string): Promise<boolean> {
  const database = getDb();
  const result = await database.runAsync(
    'DELETE FROM outgoing_queue WHERE message_id = ?',
    [message_id]
  );
  return (result.changes ?? 0) > 0;
}

// ------------------------------------------------------------------ //
// Incoming queue
// ------------------------------------------------------------------ //

export async function enqueueIncoming(entry: IncomingQueueEntry): Promise<void> {
  const now = new Date().toISOString();
  const database = getDb();
  await database.runAsync(
    `INSERT INTO incoming_queue (
      message_id, status, processed_at, created_at, updated_at
    ) VALUES (?, ?, ?, COALESCE(?, ?), ?)
    ON CONFLICT(message_id) DO UPDATE SET
      status=excluded.status,
      processed_at=excluded.processed_at,
      updated_at=excluded.updated_at`,
    [
      entry.message_id,
      entry.status,
      entry.processed_at ?? null,
      entry.created_at ?? now,
      now,
      now,
    ]
  );
}

export async function getIncoming(message_id: string): Promise<IncomingQueueEntry | null> {
  const database = getDb();
  const row = await database.getAllAsync(
    'SELECT * FROM incoming_queue WHERE message_id = ?',
    [message_id]
  );
  if (row.length === 0) return null;
  return row[0] as unknown as IncomingQueueEntry;
}

export async function listPendingIncoming(limit = 100): Promise<IncomingQueueEntry[]> {
  const database = getDb();
  const rows = await database.getAllAsync(
    `SELECT * FROM incoming_queue WHERE status = 'pending'
     ORDER BY created_at ASC LIMIT ?`,
    [limit]
  );
  return rows as unknown as IncomingQueueEntry[];
}

export async function markIncomingProcessed(message_id: string): Promise<boolean> {
  const now = new Date().toISOString();
  const database = getDb();
  const result = await database.runAsync(
    `UPDATE incoming_queue
     SET status = 'processed', processed_at = ?, updated_at = ?
     WHERE message_id = ?`,
    [now, now, message_id]
  );
  return (result.changes ?? 0) > 0;
}

export async function deleteIncoming(message_id: string): Promise<boolean> {
  const database = getDb();
  const result = await database.runAsync(
    'DELETE FROM incoming_queue WHERE message_id = ?',
    [message_id]
  );
  return (result.changes ?? 0) > 0;
}

// ------------------------------------------------------------------ //
// Delivery acknowledgements
// ------------------------------------------------------------------ //

export async function recordAck(ack: DeliveryAck): Promise<void> {
  const now = new Date().toISOString();
  const database = getDb();
  await database.runAsync(
    `INSERT INTO delivery_acks (
      ack_for, recipient_id, status, ack_timestamp, created_at
    ) VALUES (?, ?, ?, ?, COALESCE(?, ?))
    ON CONFLICT(ack_for, recipient_id) DO UPDATE SET
      status=excluded.status,
      ack_timestamp=excluded.ack_timestamp,
      created_at=excluded.created_at`,
    [
      ack.ack_for,
      ack.recipient_id,
      ack.status,
      ack.ack_timestamp ?? now,
      ack.created_at ?? now,
      now,
    ]
  );
}

export async function getAck(
  ack_for: string,
  recipient_id: string
): Promise<DeliveryAck | null> {
  const database = getDb();
  const row = await database.getAllAsync(
    `SELECT * FROM delivery_acks
     WHERE ack_for = ? AND recipient_id = ?`,
    [ack_for, recipient_id]
  );
  if (row.length === 0) return null;
  return row[0] as unknown as DeliveryAck;
}

export async function isAcknowledged(
  ack_for: string,
  recipient_id: string
): Promise<boolean> {
  const ack = await getAck(ack_for, recipient_id);
  return ack !== null;
}

export async function listAcksFor(ack_for: string): Promise<DeliveryAck[]> {
  const database = getDb();
  const rows = await database.getAllAsync(
    `SELECT * FROM delivery_acks WHERE ack_for = ? ORDER BY ack_timestamp`,
    [ack_for]
  );
  return rows as unknown as DeliveryAck[];
}

// ------------------------------------------------------------------ //
// Seen message IDs (duplicate suppression across restarts)
// ------------------------------------------------------------------ //

export async function isSeen(message_id: string): Promise<boolean> {
  const database = getDb();
  const row = await database.getAllAsync(
    'SELECT 1 FROM seen_message_ids WHERE message_id = ?',
    [message_id]
  );
  return row.length > 0;
}

export async function recordSeen(
  message_id: string,
  source_node: string
): Promise<void> {
  const now = new Date().toISOString();
  const database = getDb();
  await database.runAsync(
    `INSERT INTO seen_message_ids (message_id, first_seen, source_node)
     VALUES (?, ?, ?)
     ON CONFLICT(message_id) DO NOTHING`,
    [message_id, now, source_node]
  );
}

export async function loadSeenIds(): Promise<string[]> {
  const database = getDb();
  const rows = await database.getAllAsync<{ message_id: string }>(
    'SELECT message_id FROM seen_message_ids'
  );
  return rows.map((r) => r.message_id);
}

// ------------------------------------------------------------------ //
// Device info
// ------------------------------------------------------------------ //

export async function getLocalDeviceId(): Promise<string> {
  const database = getDb();
  const row = await database.getAllAsync<{ device_id: string }>(
    'SELECT device_id FROM devices LIMIT 1'
  );
  if (row.length > 0 && row[0].device_id) {
    return row[0].device_id;
  }
  // No device ID found; generate a new UUID and persist it.
  const newId = generateDeviceId();
  await upsertDevice({
    device_id: newId,
    device_name: newId,
    platform: 'android',
  });
  return newId;
}

export async function upsertDevice(device: DeviceInfo): Promise<void> {
  const now = new Date().toISOString();
  const database = getDb();
  await database.runAsync(
    `INSERT INTO devices (device_id, device_name, platform, created_at, updated_at)
     VALUES (?, ?, ?, COALESCE(?, ?), ?)
     ON CONFLICT(device_id) DO UPDATE SET
       device_name=excluded.device_name,
       platform=excluded.platform,
       updated_at=excluded.updated_at`,
    [
      device.device_id,
      device.device_name ?? null,
      device.platform ?? null,
      device.created_at ?? now,
      now,
      now,
    ]
  );
}

export async function getDevice(device_id: string): Promise<DeviceInfo | null> {
  const database = getDb();
  const row = await database.getAllAsync(
    'SELECT * FROM devices WHERE device_id = ?',
    [device_id]
  );
  if (row.length === 0) return null;
  return row[0] as unknown as DeviceInfo;
}

// ------------------------------------------------------------------ //
// File transfers (attachments) - Phase 1
// ------------------------------------------------------------------ //

export async function upsertAttachment(attachment: AttachmentMetadata): Promise<void> {
  const now = new Date().toISOString();
  const database = getDb();
  await database.runAsync(
    `INSERT INTO file_transfers (
      attachment_id, message_id, transfer_id, media_type, mime_type,
      filename, original_filename, file_size, sha256, timestamp,
      transfer_status, local_path, endpoint_id, direction,
      bytes_transferred, total_bytes, thumbnail_path, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, ?), ?)
    ON CONFLICT(attachment_id) DO UPDATE SET
      message_id=excluded.message_id,
      transfer_id=excluded.transfer_id,
      media_type=excluded.media_type,
      mime_type=excluded.mime_type,
      filename=excluded.filename,
      original_filename=excluded.original_filename,
      file_size=excluded.file_size,
      sha256=excluded.sha256,
      timestamp=excluded.timestamp,
      transfer_status=excluded.transfer_status,
      local_path=excluded.local_path,
      endpoint_id=excluded.endpoint_id,
      direction=excluded.direction,
      bytes_transferred=excluded.bytes_transferred,
      total_bytes=excluded.total_bytes,
      thumbnail_path=excluded.thumbnail_path,
      updated_at=excluded.updated_at`,
    [
      attachment.attachment_id,
      attachment.message_id,
      attachment.transfer_id,
      attachment.media_type,
      attachment.mime_type,
      attachment.filename,
      attachment.filename, // original_filename
      attachment.file_size,
      attachment.sha256,
      attachment.timestamp,
      attachment.transfer_status,
      attachment.local_path,
      attachment.endpoint_id ?? null,
      attachment.direction ?? 'outgoing',
      0, // bytes_transferred
      attachment.file_size, // total_bytes
      attachment.thumbnail_path ?? null,
      attachment.timestamp ?? now,
      now,
      now,
    ]
  );
}

interface AttachmentRow {
  attachment_id: string;
  message_id: string;
  transfer_id: string;
  media_type: string;
  mime_type: string;
  filename: string;
  original_filename: string;
  file_size: number;
  sha256: string;
  timestamp: string;
  transfer_status: string;
  local_path: string;
  endpoint_id: string | null;
  direction: string;
  thumbnail_path: string | null;
  created_at: string;
  updated_at: string;
}

function rowToAttachment(r: AttachmentRow): AttachmentMetadata {
  return {
    attachment_id: r.attachment_id,
    message_id: r.message_id,
    transfer_id: r.transfer_id,
    media_type: r.media_type as AttachmentMetadata['media_type'],
    mime_type: r.mime_type,
    filename: r.filename,
    file_size: r.file_size,
    sha256: r.sha256,
    timestamp: r.timestamp,
    transfer_status: r.transfer_status as AttachmentMetadata['transfer_status'],
    local_path: r.local_path,
    endpoint_id: r.endpoint_id ?? null,
    direction: (r.direction as AttachmentMetadata['direction']) ?? 'outgoing',
    thumbnail_path: r.thumbnail_path,
  };
}

export async function getAttachment(attachment_id: string): Promise<AttachmentMetadata | null> {
  const database = getDb();
  const rows = await database.getAllAsync<AttachmentRow>(
    'SELECT * FROM file_transfers WHERE attachment_id = ?',
    [attachment_id]
  );
  if (rows.length === 0) return null;
  return rowToAttachment(rows[0]);
}

export async function getAttachmentByTransferId(
  transfer_id: string
): Promise<AttachmentMetadata | null> {
  const database = getDb();
  const rows = await database.getAllAsync<AttachmentRow>(
    'SELECT * FROM file_transfers WHERE transfer_id = ? LIMIT 1',
    [transfer_id]
  );
  if (rows.length === 0) return null;
  return rowToAttachment(rows[0]);
}

export async function listIncomingAttachmentsByStatus(
  status: AttachmentMetadata['transfer_status']
): Promise<AttachmentMetadata[]> {
  const database = getDb();
  const rows = await database.getAllAsync<AttachmentRow>(
    "SELECT * FROM file_transfers WHERE direction = 'incoming' AND transfer_status = ?",
    [status]
  );
  return rows.map(rowToAttachment);
}

export async function getAttachmentsByMessage(message_id: string): Promise<AttachmentMetadata[]> {
  const database = getDb();
  const rows = await database.getAllAsync<AttachmentRow>(
    'SELECT * FROM file_transfers WHERE message_id = ?',
    [message_id]
  );
  return rows.map(rowToAttachment);
}

export async function updateAttachmentStatus(
  attachment_id: string,
  status: AttachmentMetadata['transfer_status']
): Promise<boolean> {
  const now = new Date().toISOString();
  const database = getDb();
  const result = await database.runAsync(
    'UPDATE file_transfers SET transfer_status = ?, updated_at = ? WHERE attachment_id = ?',
    [status, now, attachment_id]
  );
  return (result.changes ?? 0) > 0;
}

export async function deleteAttachment(attachment_id: string): Promise<boolean> {
  const database = getDb();
  const result = await database.runAsync(
    'DELETE FROM file_transfers WHERE attachment_id = ?',
    [attachment_id]
  );
  return (result.changes ?? 0) > 0;
}

export async function isAttachmentExists(attachment_id: string): Promise<boolean> {
  const database = getDb();
  const row = await database.getAllAsync(
    'SELECT 1 FROM file_transfers WHERE attachment_id = ?',
    [attachment_id]
  );
  return row.length > 0;
}

export async function isTransferExists(transfer_id: string): Promise<boolean> {
  const database = getDb();
  const row = await database.getAllAsync(
    'SELECT 1 FROM file_transfers WHERE transfer_id = ?',
    [transfer_id]
  );
  return row.length > 0;
}
