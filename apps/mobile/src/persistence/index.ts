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
import type {
  StoredMessage,
  OutgoingQueueEntry,
  IncomingQueueEntry,
  DeliveryAck,
  DeviceInfo,
} from '../types';

let db: SQLiteDatabase | null = null;

/** Path/name of the device-local database file. */
export const DB_NAME = 'disastermesh.db';

/** Initialize the database and run the schema. Idempotent. */
export async function initDb(): Promise<SQLiteDatabase> {
  if (db) return db;
  // @ts-expect-error expo-sqlite may not be present in non-RN environments
  db = (await SQLite.openDatabaseAsync(DB_NAME)) as SQLiteDatabase;
  await db.execAsync(SCHEMA);
  return db;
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
  limit = 200,
}: { status?: string; direction?: string; limit?: number } = {}): Promise<StoredMessage[]> {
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
  if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ');
  sql += ' ORDER BY created_at DESC LIMIT ?';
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
