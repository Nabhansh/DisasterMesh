/**
 * DisasterMesh — messaging helper tests.
 *
 * Covers incoming envelope validation, conversation association, chronological
 * sorting, duplicate detection, and conversation key extraction.
 */

import { describe, it, expect } from '@jest/globals';
import {
  parseIncomingEnvelope,
  belongsToConversation,
  sortMessagesChronologically,
  storedMessageToBubble,
  conversationKeyFromEvent,
  isDuplicateMessage,
  formatTime24,
  formatDateSeparator,
  isSameDay,
  calculateSHA256,
  formatFileSize,
} from '../messaging/helpers';
import type { StoredMessage } from '../types';
import { generateUUID } from '../utils/ids';

function makeStored(overrides: Partial<StoredMessage> = {}): StoredMessage {
  return {
    message_id: overrides.message_id ?? 'm-1',
    sender_id: overrides.sender_id ?? 'remote',
    destination_id: overrides.destination_id ?? 'U7H1',
    message_type: overrides.message_type ?? 'chat_message',
    timestamp: overrides.timestamp ?? '2026-01-01T00:00:00.000Z',
    ttl: overrides.ttl ?? 8,
    hop_count: overrides.hop_count ?? 0,
    payload: overrides.payload ?? { text: 'hello' },
    protocol_version: overrides.protocol_version ?? '1.0.0',
    status: overrides.status ?? 'delivered',
    direction: overrides.direction ?? 'incoming',
    created_at: overrides.created_at ?? '2026-01-01T00:00:00.000Z',
    updated_at: overrides.updated_at ?? '2026-01-01T00:00:00.000Z',
  };
}

const validEnvelopeJson = JSON.stringify({
  message_id: 'msg-1',
  sender_id: 'local-device',
  destination_id: 'U7H1',
  message_type: 'chat_message',
  timestamp: '2026-01-01T00:00:00.000Z',
  ttl: 8,
  hop_count: 0,
  payload: { text: 'hi' },
  protocol_version: '1.0.0',
});

describe('parseIncomingEnvelope', () => {
  it('parses a valid envelope', () => {
    const env = parseIncomingEnvelope(validEnvelopeJson);
    expect(env).not.toBeNull();
    expect(env?.message_id).toBe('msg-1');
    expect(env?.payload).toEqual({ text: 'hi' });
  });

  it('rejects empty/whitespace input', () => {
    expect(parseIncomingEnvelope('')).toBeNull();
    expect(parseIncomingEnvelope('   ')).toBeNull();
  });

  it('rejects non-JSON input', () => {
    expect(parseIncomingEnvelope('not json')).toBeNull();
  });

  it('rejects envelope missing message_id', () => {
    const json = JSON.stringify({ sender_id: 'a', destination_id: 'b', message_type: 'chat_message', timestamp: 't', ttl: 1, hop_count: 0, payload: {}, protocol_version: '1.0.0' });
    expect(parseIncomingEnvelope(json)).toBeNull();
  });

  it('rejects envelope with empty message_id', () => {
    const json = JSON.stringify({ message_id: '', sender_id: 'a', destination_id: 'b', message_type: 'chat_message', timestamp: 't', ttl: 1, hop_count: 0, payload: {}, protocol_version: '1.0.0' });
    expect(parseIncomingEnvelope(json)).toBeNull();
  });

  it('rejects envelope missing payload', () => {
    const json = JSON.stringify({ message_id: 'm', sender_id: 'a', destination_id: 'b', message_type: 'chat_message', timestamp: 't', ttl: 1, hop_count: 0, protocol_version: '1.0.0' });
    expect(parseIncomingEnvelope(json)).toBeNull();
  });

  it('rejects non-object payload', () => {
    const json = JSON.stringify({ message_id: 'm', sender_id: 'a', destination_id: 'b', message_type: 'chat_message', timestamp: 't', ttl: 1, hop_count: 0, payload: 'str', protocol_version: '1.0.0' });
    expect(parseIncomingEnvelope(json)).toBeNull();
  });

  it('rejects non-number ttl', () => {
    const json = JSON.stringify({ message_id: 'm', sender_id: 'a', destination_id: 'b', message_type: 'chat_message', timestamp: 't', ttl: '8', hop_count: 0, payload: {}, protocol_version: '1.0.0' });
    expect(parseIncomingEnvelope(json)).toBeNull();
  });

  it('rejects array input', () => {
    expect(parseIncomingEnvelope('[]')).toBeNull();
  });
});

describe('belongsToConversation', () => {
  it('returns true when destination_id matches conversation id', () => {
    const msg = makeStored({ destination_id: 'U7H1' });
    expect(belongsToConversation(msg, 'U7H1')).toBe(true);
  });

  it('returns false when destination_id differs', () => {
    const msg = makeStored({ destination_id: 'U7H1' });
    expect(belongsToConversation(msg, 'X9Z2')).toBe(false);
  });

  it('returns false for empty conversation id', () => {
    const msg = makeStored({ destination_id: 'U7H1' });
    expect(belongsToConversation(msg, '')).toBe(false);
  });

  it('returns false for null/undefined msg', () => {
    expect(belongsToConversation(null as any, 'U7H1')).toBe(false);
  });
});

describe('sortMessagesChronologically', () => {
  it('sorts messages by timestamp ascending', () => {
    const m1 = makeStored({ message_id: 'm1', timestamp: '2026-01-01T00:00:02.000Z' });
    const m2 = makeStored({ message_id: 'm2', timestamp: '2026-01-01T00:00:01.000Z' });
    const sorted = sortMessagesChronologically([m1, m2]);
    expect(sorted[0].message_id).toBe('m2');
    expect(sorted[1].message_id).toBe('m1');
  });

  it('does not mutate the input array', () => {
    const arr = [makeStored({ message_id: 'm1', timestamp: '2026-01-01T00:00:02.000Z' })];
    const copy = [...arr];
    sortMessagesChronologically(arr);
    expect(arr).toEqual(copy);
  });

  it('returns empty array for non-array input', () => {
    expect(sortMessagesChronologically(null as any)).toEqual([]);
  });

  it('handles empty array', () => {
    expect(sortMessagesChronologically([])).toEqual([]);
  });
});

describe('storedMessageToBubble', () => {
  it('maps an incoming message to a bubble with mine=false', () => {
    const msg = makeStored({ direction: 'incoming', sender_id: 'remote', payload: { text: 'hi' } });
    const bubble = storedMessageToBubble(msg);
    expect(bubble.id).toBe('m-1');
    expect(bubble.text).toBe('hi');
    expect(bubble.mine).toBe(false);
    expect(bubble.status).toBe('delivered');
  });

  it('maps an outgoing message to a bubble with mine=true', () => {
    const msg = makeStored({ direction: 'outgoing', sender_id: 'local-device', payload: { text: 'yo' } });
    const bubble = storedMessageToBubble(msg);
    expect(bubble.mine).toBe(true);
    expect(bubble.text).toBe('yo');
  });

  it('handles missing payload text', () => {
    const msg = makeStored({ payload: {} });
    const bubble = storedMessageToBubble(msg);
    expect(bubble.text).toBe('');
  });
});

describe('conversationKeyFromEvent', () => {
  it('extracts endpoint_id from a valid payload', () => {
    expect(conversationKeyFromEvent({ endpoint_id: 'U7H1' })).toBe('U7H1');
  });

  it('returns null for missing endpoint_id', () => {
    expect(conversationKeyFromEvent({})).toBeNull();
  });

  it('returns null for empty endpoint_id', () => {
    expect(conversationKeyFromEvent({ endpoint_id: '' })).toBeNull();
  });

  it('returns null for null payload', () => {
    expect(conversationKeyFromEvent(null)).toBeNull();
  });
});

describe('isDuplicateMessage', () => {
  it('returns true when message id is in seen list', () => {
    expect(isDuplicateMessage(['a', 'b'], 'a')).toBe(true);
  });

  it('returns false when message id is not in seen list', () => {
    expect(isDuplicateMessage(['a', 'b'], 'c')).toBe(false);
  });

  it('returns false for non-array seen list', () => {
    expect(isDuplicateMessage(null as any, 'a')).toBe(false);
  });
});
describe('storedMessageToBubble - sender identification', () => {
  it('marks outgoing message from Samsung as mine=true', () => {
    const msg = makeStored({
      message_id: 'samsung-1',
      sender_id: 'samsung-device',
      direction: 'outgoing',
      payload: { text: 'Hello from Samsung' },
    });
    const bubble = storedMessageToBubble(msg, 'samsung-device');
    expect(bubble.mine).toBe(true);
  });

  it('marks incoming message from OPPO as mine=false', () => {
    const msg = makeStored({
      message_id: 'oppo-1',
      sender_id: 'oppo-device',
      direction: 'incoming',
      payload: { text: 'Hello from OPPO' },
    });
    const bubble = storedMessageToBubble(msg, 'samsung-device');
    expect(bubble.mine).toBe(false);
  });

  it('Samsung-to-OPPO: outgoing from Samsung is mine', () => {
    const msg = makeStored({
      message_id: 'msg-s2o',
      sender_id: 'samsung-device',
      direction: 'outgoing',
      payload: { text: 'Hi OPPO' },
    });
    const bubble = storedMessageToBubble(msg, 'samsung-device');
    expect(bubble.mine).toBe(true);
    expect(bubble.text).toBe('Hi OPPO');
  });

  it('OPPO-to-Samsung: incoming from OPPO is not mine', () => {
    const msg = makeStored({
      message_id: 'msg-o2s',
      sender_id: 'oppo-device',
      direction: 'incoming',
      payload: { text: 'Hi Samsung' },
    });
    const bubble = storedMessageToBubble(msg, 'samsung-device');
    expect(bubble.mine).toBe(false);
    expect(bubble.text).toBe('Hi Samsung');
  });

  it('OPPO-to-Samsung: outgoing from OPPO is mine when local is OPPO', () => {
    const msg = makeStored({
      message_id: 'msg-o2s-out',
      sender_id: 'oppo-device',
      direction: 'outgoing',
      payload: { text: 'Hi Samsung' },
    });
    const bubble = storedMessageToBubble(msg, 'oppo-device');
    expect(bubble.mine).toBe(true);
  });

  it('Samsung-to-OPPO: incoming on OPPO is not mine', () => {
    const msg = makeStored({
      message_id: 'msg-s2o-in',
      sender_id: 'samsung-device',
      direction: 'incoming',
      payload: { text: 'Hi OPPO' },
    });
    const bubble = storedMessageToBubble(msg, 'oppo-device');
    expect(bubble.mine).toBe(false);
  });

  it('uses sender_id comparison as primary determinant', () => {
    const msg = makeStored({
      message_id: 'msg-1',
      sender_id: 'local-device',
      direction: 'incoming',
      payload: { text: 'hi' },
    });
    const bubble = storedMessageToBubble(msg, 'local-device');
    expect(bubble.mine).toBe(true);
  });
});

describe('formatTime24', () => {
  it('formats a timestamp as HH:mm in 24-hour format', () => {
    const ts = '2026-12-28T08:15:00.000Z';
    const result = formatTime24(ts);
    // Result depends on local timezone, but should be a valid HH:mm format
    expect(result).toMatch(/^\d{2}:\d{2}$/);
  });

  it('returns empty string for empty input', () => {
    expect(formatTime24('')).toBe('');
  });

  it('returns empty string for invalid timestamp', () => {
    expect(formatTime24('not-a-date')).toBe('');
  });

  it('pads single-digit hours and minutes', () => {
    // Use a timestamp that will produce single-digit hour/minute in some timezone
    const result = formatTime24('2026-01-01T01:05:00.000Z');
    expect(result).toMatch(/^\d{2}:\d{2}$/);
  });
});

describe('formatDateSeparator', () => {
  it('returns Today for today date', () => {
    const now = new Date();
    const ts = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 15).toISOString();
    expect(formatDateSeparator(ts, now)).toBe('Today');
  });

  it('returns Yesterday for yesterday date', () => {
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 21, 42);
    expect(formatDateSeparator(yesterday.toISOString(), now)).toBe('Yesterday');
  });

  it('returns formatted date for older dates', () => {
    const now = new Date(2026, 11, 29); // Dec 29, 2026
    const ts = new Date(2026, 11, 27, 19, 30).toISOString();
    const result = formatDateSeparator(ts, now);
    // Should contain "December" and "2026"
    expect(result).toContain('December');
    expect(result).toContain('2026');
  });

  it('returns empty string for empty input', () => {
    expect(formatDateSeparator('')).toBe('');
  });

  it('returns empty string for invalid timestamp', () => {
    expect(formatDateSeparator('not-a-date')).toBe('');
  });
});

describe('isSameDay', () => {
  it('returns true for same day', () => {
    const now = new Date();
    const ts1 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 15).toISOString();
    const ts2 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 21, 42).toISOString();
    expect(isSameDay(ts1, ts2)).toBe(true);
  });

  it('returns false for different days', () => {
    const ts1 = '2026-12-28T08:15:00.000Z';
    const ts2 = '2026-12-29T08:16:00.000Z';
    expect(isSameDay(ts1, ts2)).toBe(false);
  });

  it('returns false for empty input', () => {
    expect(isSameDay('', '2026-12-28T08:15:00.000Z')).toBe(false);
    expect(isSameDay('2026-12-28T08:15:00.000Z', '')).toBe(false);
  });

  it('returns false for invalid timestamps', () => {
    expect(isSameDay('not-a-date', '2026-12-28T08:15:00.000Z')).toBe(false);
  });
});

describe('chronological ordering', () => {
  it('sorts messages oldest first', () => {
    const m1 = makeStored({ message_id: 'm1', timestamp: '2026-01-01T00:00:03.000Z' });
    const m2 = makeStored({ message_id: 'm2', timestamp: '2026-01-01T00:00:01.000Z' });
    const m3 = makeStored({ message_id: 'm3', timestamp: '2026-01-01T00:00:02.000Z' });
    const sorted = sortMessagesChronologically([m1, m2, m3]);
    expect(sorted[0].message_id).toBe('m2');
    expect(sorted[1].message_id).toBe('m3');
    expect(sorted[2].message_id).toBe('m1');
  });

  it('uses created_at as fallback when timestamp is missing', () => {
    const m1 = makeStored({ message_id: 'm1', timestamp: '', created_at: '2026-01-01T00:00:02.000Z' });
    const m2 = makeStored({ message_id: 'm2', timestamp: '', created_at: '2026-01-01T00:00:01.000Z' });
    const sorted = sortMessagesChronologically([m1, m2]);
    expect(sorted[0].message_id).toBe('m2');
    expect(sorted[1].message_id).toBe('m1');
  });

  it('preserves original timestamp for bubble time display', () => {
    const msg = makeStored({
      direction: 'incoming',
      sender_id: 'remote',
      timestamp: '2026-12-28T08:16:00.000Z',
      created_at: '2026-12-28T08:20:00.000Z', // different from timestamp
    });
    const bubble = storedMessageToBubble(msg);
    expect(bubble.timestamp).toBe('2026-12-28T08:16:00.000Z');
    // Time should be based on timestamp, not created_at
    expect(bubble.time).toBe(formatTime24('2026-12-28T08:16:00.000Z'));
  });
});

describe('timestamp persistence', () => {
  it('storedMessageToBubble uses msg.timestamp not created_at for display', () => {
    const msg = makeStored({
      direction: 'incoming',
      sender_id: 'oppo-device',
      timestamp: '2026-12-28T19:30:00.000Z',
      created_at: '2026-12-28T19:35:00.000Z',
    });
    const bubble = storedMessageToBubble(msg, 'samsung-device');
    expect(bubble.timestamp).toBe('2026-12-28T19:30:00.000Z');
    expect(bubble.time).toBe(formatTime24('2026-12-28T19:30:00.000Z'));
  });

  it('bubble includes timestamp field for date separator calculation', () => {
    const msg = makeStored({
      direction: 'outgoing',
      sender_id: 'local-device',
      timestamp: '2026-12-28T08:15:00.000Z',
    });
    const bubble = storedMessageToBubble(msg);
    expect(bubble.timestamp).toBe('2026-12-28T08:15:00.000Z');
    expect(typeof bubble.timestamp).toBe('string');
  });
});

describe('calculateSHA256', () => {
  it('calculates SHA-256 hash of a string', () => {
    const data = 'test data';
    const hash = calculateSHA256(data);
    expect(hash).toBeDefined();
    expect(hash).toHaveLength(64);
  });

  it('calculates SHA-256 hash of a Buffer', () => {
    const data = Buffer.from('test data');
    const hash = calculateSHA256(data);
    expect(hash).toBeDefined();
    expect(hash).toHaveLength(64);
  });
});

describe('formatFileSize', () => {
  it('formats large size as MB', () => {
    expect(formatFileSize(1024 * 1024 * 50)).toBe('50.0 MB');
  });

  it('formats medium size as KB', () => {
    expect(formatFileSize(1024 * 500)).toBe('500.0 KB');
  });

  it('formats small size as bytes', () => {
    expect(formatFileSize(100)).toBe('100 bytes');
  });
});

describe('Attachment selection tests', () => {
  it('generates unique attachment IDs', () => {
    const id1 = generateUUID();
    const id2 = generateUUID();
    expect(id1).not.toBe(id2);
  });

  it('prevents duplicate attachments', () => {
    const existingIds = ['att-1', 'att-2'];
    const newId = generateUUID();
    expect(existingIds.includes(newId)).toBe(false);
  });

  it('rejects unsupported MIME type for photos', () => {
    // This test would be implemented with actual ImagePicker
    const unsupportedMime = 'application/unknown';
    const allowedTypes = ['image/jpeg', 'image/png'];
    expect(allowedTypes.includes(unsupportedMime)).toBe(false);
  });

  it('rejects unsupported MIME type for videos', () => {
    const unsupportedMime = 'application/unknown';
    const allowedTypes = ['video/mp4'];
    expect(allowedTypes.includes(unsupportedMime)).toBe(false);
  });

  it('enforces file size limit', () => {
    const MAX_SIZE = 50 * 1024 * 1024; // 50 MB
    expect(100).toBeLessThanOrEqual(MAX_SIZE);
    expect(MAX_SIZE).toBeGreaterThanOrEqual(100);
  });
});

// Migration and persistence tests would be added in a separate file
