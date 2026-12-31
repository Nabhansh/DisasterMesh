/**
 * DisasterMesh — messaging helpers.
 *
 * Pure, testable logic for validating incoming message envelopes, associating
 * messages with conversations, sorting messages chronologically, and mapping
 * stored messages to UI bubbles. Free of native imports and SQLite so it can
 * be unit tested under Jest.
 */

import type { StoredMessage, MessageEnvelope } from '../types';
import type { FileTransferManifest } from '../transport/types';

export interface MessageBubble {
  id: string;
  text: string;
  mine: boolean;
  status: string;
  time: string;
  timestamp: string;
}

/**
 * Calculate SHA-256 hex digest of a string or Buffer.
 * Used for file integrity verification (Node.js / Jest environment).
 * In React Native production, SHA-256 is computed natively via the MeshTransportModule.
 */
export function calculateSHA256(data: string | Buffer): string {
  // Dynamic require to avoid Metro bundler resolving Node.js built-in 'crypto'.
  // Jest provides Node.js environment where 'crypto' is available natively.
  let createHash: any;
  try {
    createHash = require('crypto').createHash;
  } catch {
    // Fallback for non-Node environments: delegate to native module.
    throw new Error('Use native module computeFileSha256 in production RN app.');
  }
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Calculate SHA-256 hex digest of a file using a streaming implementation.
 * Reads the file in 64 KB chunks to avoid loading the entire file into memory.
 * Works in Node.js / Jest environments. In the React Native production runtime,
 * the native Kotlin module (computeFileSha256) provides this functionality.
 */
export async function calculateFileSha256(filePath: string): Promise<string> {
  // Dynamic require to avoid breaking non-Node (React Native) bundlers.
  let nodeFs: any;
  let nodeCrypto: any;
  try {
    nodeFs = require('fs');
    nodeCrypto = require('crypto');
  } catch (e) {
    throw new Error('calculateFileSha256 requires a Node.js environment. Use the native module in production.');
  }
  return new Promise<string>((resolve, reject) => {
    try {
      const hash = nodeCrypto.createHash('sha256');
      const stream = nodeFs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
      stream.on('data', (chunk: Buffer) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', (err: Error) => reject(err));
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Parse a FileTransferManifest from a JSON string.
 * Returns null when the payload is not a valid manifest.
 */
export function parseFileTransferManifest(raw: string): FileTransferManifest | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  let obj: any;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return null;
  }
  if (typeof obj.protocol_version !== 'string') {
    return null;
  }
  if (typeof obj.message_id !== 'string' || obj.message_id.length === 0) {
    return null;
  }
  if (typeof obj.attachment_id !== 'string' || obj.attachment_id.length === 0) {
    return null;
  }
  if (typeof obj.transfer_id !== 'string' || obj.transfer_id.length === 0) {
    return null;
  }
  if (typeof obj.sender_id !== 'string') {
    return null;
  }
  if (typeof obj.filename !== 'string') {
    return null;
  }
  if (typeof obj.mime_type !== 'string') {
    return null;
  }
  if (typeof obj.file_size !== 'number') {
    return null;
  }
  if (typeof obj.sha256 !== 'string') {
    return null;
  }
  if (typeof obj.timestamp !== 'string') {
    return null;
  }
  return {
    protocol_version: obj.protocol_version,
    message_id: obj.message_id,
    attachment_id: obj.attachment_id,
    transfer_id: obj.transfer_id,
    sender_id: obj.sender_id,
    filename: obj.filename,
    mime_type: obj.mime_type,
    file_size: obj.file_size,
    sha256: obj.sha256,
    timestamp: obj.timestamp,
  };
}

/**
 * Generate a FileTransferManifest from local attachment metadata.
 * The caller must calculate sha256 before calling this.
 */
export function generateManifest(attachment: {
  attachment_id: string;
  message_id: string;
  transfer_id: string;
  media_type: 'photo' | 'video';
  mime_type: string;
  filename: string;
  file_size: number;
  sha256: string;
  timestamp: string;
  sender_id: string;
}): FileTransferManifest {
  return {
    protocol_version: '1.0.0',
    message_id: attachment.message_id,
    attachment_id: attachment.attachment_id,
    transfer_id: attachment.transfer_id,
    sender_id: attachment.sender_id,
    filename: attachment.filename,
    mime_type: attachment.mime_type,
    file_size: attachment.file_size,
    sha256: attachment.sha256,
    timestamp: attachment.timestamp,
  };
}

/**
 * Format file size into human-readable format (KB, MB).
 */
export function formatFileSize(size: number): string {
  if (size >= 1024 * 1024) {
    return (size / (1024 * 1024)).toFixed(1) + ' MB';
  }
  if (size >= 1024) {
    return (size / 1024).toFixed(1) + ' KB';
  }
  return size + ' bytes';
}

/**
 * Parse and validate an incoming message payload string into a MessageEnvelope.
 * Returns null when the payload is not a valid envelope.
 */
export function parseIncomingEnvelope(raw: string): MessageEnvelope | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  let obj: any;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return null;
  }
  if (typeof obj.message_id !== 'string' || obj.message_id.length === 0) {
    return null;
  }
  if (typeof obj.sender_id !== 'string') {
    return null;
  }
  if (typeof obj.destination_id !== 'string') {
    return null;
  }
  if (typeof obj.message_type !== 'string') {
    return null;
  }
  if (typeof obj.timestamp !== 'string') {
    return null;
  }
  if (typeof obj.protocol_version !== 'string') {
    return null;
  }
  if (typeof obj.payload !== 'object' || obj.payload === null || Array.isArray(obj.payload)) {
    return null;
  }
  if (typeof obj.ttl !== 'number') {
    return null;
  }
  if (typeof obj.hop_count !== 'number') {
    return null;
  }
  return {
    message_id: obj.message_id,
    sender_id: obj.sender_id,
    destination_id: obj.destination_id,
    message_type: obj.message_type as MessageEnvelope['message_type'],
    timestamp: obj.timestamp,
    ttl: obj.ttl,
    hop_count: obj.hop_count,
    payload: obj.payload,
    protocol_version: obj.protocol_version,
    signature: obj.signature,
  };
}

/**
 * True when a stored message belongs to the given conversation id.
 * A conversation is keyed by the remote endpoint id for both directions.
 */
export function belongsToConversation(msg: StoredMessage, conversationId: string): boolean {
  if (!msg || typeof conversationId !== 'string' || conversationId.length === 0) {
    return false;
  }
  return msg.destination_id === conversationId;
}

/**
 * Sort stored messages chronologically by timestamp (falling back to created_at).
 */
export function sortMessagesChronologically(messages: StoredMessage[]): StoredMessage[] {
  if (!Array.isArray(messages)) return [];
  return [...messages].sort((a, b) => {
    const da = parseTimestamp(a?.timestamp || a?.created_at);
    const db = parseTimestamp(b?.timestamp || b?.created_at);
    const ta = da ? da.getTime() : 0;
    const tb = db ? db.getTime() : 0;
    return ta - tb;
  });
}

/**
 * Parse a timestamp that may be an ISO 8601 string, a Unix timestamp in
 * seconds, or a Unix timestamp in milliseconds. Returns a Date or null.
 */
export function parseTimestamp(value: any): Date | null {
  if (value === null || value === undefined) return null;
  // Handle numbers (Unix timestamps).
  if (typeof value === 'number') {
    if (!isFinite(value)) return null;
    // Heuristic: if the value looks like seconds (less than 1e12), treat as seconds.
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    if (isNaN(d.getTime())) return null;
    return d;
  }
  if (typeof value !== 'string' || value.length === 0) return null;
  // Try ISO / date string first.
  let d = new Date(value);
  if (!isNaN(d.getTime())) return d;
  // Try numeric string (Unix timestamp).
  const num = Number(value);
  if (!isNaN(num) && isFinite(num)) {
    const ms = num < 1e12 ? num * 1000 : num;
    d = new Date(ms);
    if (!isNaN(d.getTime())) return d;
  }
  return null;
}

/**
 * Format a timestamp as HH:mm in 24-hour format using the device's local timezone.
 */
export function formatTime24(timestamp: any): string {
  const d = parseTimestamp(timestamp);
  if (!d) return '';
  try {
    const hours = d.getHours().toString().padStart(2, '0');
    const minutes = d.getMinutes().toString().padStart(2, '0');
    return `${hours}:${minutes}`;
  } catch {
    return '';
  }
}

/**
 * Format a date separator label: "Today", "Yesterday", or "28 December 2026".
 * Uses the device's local timezone.
 */
export function formatDateSeparator(timestamp: any, now: Date = new Date()): string {
  const d = parseTimestamp(timestamp);
  if (!d) return '';
  try {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const msgDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const diffDays = Math.floor((today.getTime() - msgDate.getTime()) / (1000 * 60 * 60 * 24));
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
  } catch {
    return '';
  }
}

/**
 * Returns true when two timestamps fall on the same calendar day (local timezone).
 */
export function isSameDay(ts1: any, ts2: any): boolean {
  const d1 = parseTimestamp(ts1);
  const d2 = parseTimestamp(ts2);
  if (!d1 || !d2) return false;
  try {
    return (
      d1.getFullYear() === d2.getFullYear() &&
      d1.getMonth() === d2.getMonth() &&
      d1.getDate() === d2.getDate()
    );
  } catch {
    return false;
  }
}

/**
 * Map a stored message to a UI bubble. `localSenderId` identifies the local
 * device so outgoing messages are marked as mine.
 */
export function storedMessageToBubble(
  msg: StoredMessage,
  localSenderId: string = 'local-device'
): MessageBubble {
  const payload = (msg?.payload ?? {}) as Record<string, unknown>;
  const text = typeof payload.text === 'string' ? payload.text : '';
  // Use sender_id comparison as the ONLY determinant for mine status.
  // A message is "mine" if and only if its sender_id matches the local device ID.
  const mine = msg.sender_id === localSenderId;
  // Use timestamp from envelope for display, with validation.
  let timestamp = msg.timestamp;
  if (!timestamp || typeof timestamp !== 'string') {
    timestamp = msg.created_at;
  }
  // Normalize to ISO string for consistent display and persistence.
  const parsed = parseTimestamp(timestamp);
  if (parsed) {
    timestamp = parsed.toISOString();
  } else {
    timestamp = timestamp || '';
  }
  const time = formatTime24(timestamp);
  return {
    id: msg.message_id,
    text,
    mine,
    status: msg.status,
    time,
    timestamp: timestamp || '',
  };
}


/**
 * Returns true when an envelope is part of the file transfer protocol (manifest,
 * FILE_READY or FILE_RECEIVED_VERIFIED) and must not be persisted as a chat
 * message by the app-level message listener.
 */
export function isFileTransferEnvelope(envelope: MessageEnvelope | null): boolean {
  if (!envelope || envelope.message_type !== 'chat_message') return false;
  const payload = (envelope.payload ?? {}) as Record<string, unknown>;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const type = payload.type;
  if (type === 'file_manifest' || type === 'file_ready' || type === 'file_received_verified') {
    return true;
  }
  return payload.manifest != null;
}

/**
 * Extract a usable conversation key from an onMessageReceived event payload.
 * Returns null when the payload does not carry a usable endpoint id.
 */
export function conversationKeyFromEvent(payload: Record<string, unknown> | null | undefined): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const id = payload.endpoint_id;
  if (typeof id !== 'string' || id.length === 0) return null;
  return id;
}

/**
 * Returns true when a message id has already been recorded as seen.
 * Caller is responsible for the actual DB lookup; this is a pure predicate
 * helper kept for symmetry with the dedup flow.
 */
export function isDuplicateMessage(seenIds: string[], messageId: string): boolean {
  if (!Array.isArray(seenIds) || typeof messageId !== 'string') return false;
  return seenIds.includes(messageId);
}

/**
 * Allowed MIME types for file transfer (photos and videos).
 */
export const ALLOWED_MIME_TYPES = {
  photo: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  video: ['video/mp4', 'video/quicktime', 'video/3gpp'],
};

/**
 * Maximum allowed file size for transfer (50 MB).
 */
export const MAX_TRANSFER_FILE_SIZE = 50 * 1024 * 1024;

/**
 * Sanitize a display filename by removing unsafe characters.
 * Device-local fields (local_path, thumbnail_path) must NEVER be included.
 */
export function sanitizeFilename(name: string): string {
  if (typeof name !== 'string') return 'file';
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.+/g, '.');
}

/**
 * Verify file integrity by comparing expected vs actual size and SHA-256.
 * Returns { valid: boolean, error?: string }.
 */
export function verifyFileIntegrity(
  actualSize: number,
  expectedSize: number,
  actualSha256: string,
  expectedSha256: string
): { valid: boolean; error?: string } {
  if (actualSize !== expectedSize) {
    return { valid: false, error: `File size mismatch: expected ${expectedSize}, got ${actualSize}` };
  }
  if (actualSha256 !== expectedSha256) {
    return { valid: false, error: `SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha256}` };
  }
  return { valid: true };
}

/**
 * Validate a FileTransferManifest for correctness.
 * Checks: required fields, file size limits, supported MIME type.
 * Returns { valid: boolean, errors: string[] }.
 */
export function validateFileTransferManifest(
  manifest: FileTransferManifest,
  options?: { maxFileSize?: number; allowedMimeTypes?: string[] }
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const maxFileSize = options?.maxFileSize ?? MAX_TRANSFER_FILE_SIZE;
  const allowedMimeTypes = options?.allowedMimeTypes ?? [...ALLOWED_MIME_TYPES.photo, ...ALLOWED_MIME_TYPES.video];

  if (!manifest || typeof manifest !== 'object') {
    errors.push('Manifest is not a valid object');
    return { valid: false, errors };
  }
  // Validate protocol version.
  if (typeof manifest.protocol_version !== 'string' || manifest.protocol_version.length === 0) {
    errors.push('Missing or invalid protocol_version');
  } else if (manifest.protocol_version !== '1.0.0') {
    errors.push('Unsupported protocol version: ' + manifest.protocol_version);
  }
  if (typeof manifest.transfer_id !== 'string' || manifest.transfer_id.length === 0) {
    errors.push('Missing or invalid transfer_id');
  }
  if (typeof manifest.message_id !== 'string' || manifest.message_id.length === 0) {
    errors.push('Missing or invalid message_id');
  }
  if (typeof manifest.attachment_id !== 'string' || manifest.attachment_id.length === 0) {
    errors.push('Missing or invalid attachment_id');
  }
  if (typeof manifest.sender_id !== 'string' || manifest.sender_id.length === 0) {
    errors.push('Missing or invalid sender_id');
  }
  if (typeof manifest.filename !== 'string') {
    errors.push('Missing or invalid filename');
  }
  if (typeof manifest.mime_type !== 'string') {
    errors.push('Missing or invalid mime_type');
  } else if (!allowedMimeTypes.includes(manifest.mime_type)) {
    errors.push(`Unsupported MIME type: ${manifest.mime_type}`);
  }
  if (typeof manifest.file_size !== 'number' || manifest.file_size < 0) {
    errors.push('Missing or invalid file_size');
  } else if (manifest.file_size > maxFileSize) {
    errors.push(`File size exceeds maximum: ${manifest.file_size} > ${maxFileSize}`);
  }
  if (typeof manifest.sha256 !== 'string' || manifest.sha256.length === 0) {
    errors.push('Missing or invalid sha256');
  } else if (!/^[0-9a-fA-F]{64}$/.test(manifest.sha256)) {
    errors.push('Invalid SHA-256 format: expected 64-character hex string');
  }
  if (typeof manifest.timestamp !== 'string' || manifest.timestamp.length === 0) {
    errors.push('Missing or invalid timestamp');
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Check if a transfer ID is already known (duplicate detection).
 */
export function isDuplicateTransfer(
  transferId: string,
  knownTransferIds: string[]
): boolean {
  if (typeof transferId !== 'string' || !Array.isArray(knownTransferIds)) return false;
  return knownTransferIds.includes(transferId);
}

/**
 * Check if a manifest is associated with the correct endpoint.
 * The endpoint_id + transfer_id combination must match the pending transfer.
 */
export function isCorrectEndpointAssociation(
  manifestTransferId: string,
  manifestEndpointId: string,
  pendingTransfer: { transfer_id: string; endpoint_id: string } | null
): boolean {
  if (!pendingTransfer) return false;
  return (
    pendingTransfer.transfer_id === manifestTransferId &&
    pendingTransfer.endpoint_id === manifestEndpointId
  );
}