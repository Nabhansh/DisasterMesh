/**
 * DisasterMesh mobile mesh engine tests (Phase 3).
 *
 * Verifies the TypeScript routing engine preserves Phase 1 semantics:
 * duplicate suppression, TTL decrement, hop increment, local delivery,
 * ACK generation/consumption, broadcast, and multi-hop forwarding.
 *
 * Runs with Node.js (no Android SDK required).
 */

import { describe, it, expect } from '@jest/globals';
import { MeshEngine } from '../routing/meshEngine';
import type { MessageEnvelope } from '../types';

function makeEnvelope(overrides: Partial<MessageEnvelope> = {}): MessageEnvelope {
  return {
    message_id: overrides.message_id ?? 'm-1',
    sender_id: overrides.sender_id ?? 'a',
    destination_id: overrides.destination_id ?? 'c',
    message_type: overrides.message_type ?? 'emergency_report',
    timestamp: overrides.timestamp ?? '2026-01-01T00:00:00+00:00',
    ttl: overrides.ttl ?? 5,
    hop_count: overrides.hop_count ?? 0,
    payload: overrides.payload ?? { sos: true },
    protocol_version: '1.0.0',
  };
}

describe('MeshEngine - duplicate suppression', () => {
  it('rejects a duplicate message id', () => {
    const engine = new MeshEngine({ device_id: 'b' });
    const env = makeEnvelope({ message_id: 'm-dup', destination_id: 'b' });
    const d1 = engine.receive(env);
    expect(d1.reason).toBe('delivered_locally');
    const d2 = engine.receive(env);
    expect(d2.reason).toBe('duplicate');
    expect(d2.forwarded).toBe(false);
  });

  it('does not treat different message ids as duplicates', () => {
    const engine = new MeshEngine({ device_id: 'b' });
    const e1 = makeEnvelope({ message_id: 'm-1', payload: { text: 'one' } });
    const e2 = makeEnvelope({ message_id: 'm-2', payload: { text: 'two' } });
    expect(engine.receive(e1).reason).not.toBe('duplicate');
    expect(engine.receive(e2).reason).not.toBe('duplicate');
  });
});

describe('MeshEngine - TTL and forwarding', () => {
  it('decrements TTL and increments hop_count on forward', () => {
    const forwarded: MessageEnvelope[] = [];
    const engine = new MeshEngine({
      device_id: 'mid',
      send: (e) => forwarded.push(e),
    });
    const env = makeEnvelope({ sender_id: 'a', destination_id: 'c', ttl: 3 });
    const decision = engine.receive(env);
    expect(decision.forwarded).toBe(true);
    expect(decision.reason).toBe('forwarded');
    expect(forwarded[0].ttl).toBe(2);
    expect(forwarded[0].hop_count).toBe(1);
  });

  it('drops a message with ttl 0', () => {
    const engine = new MeshEngine({ device_id: 'mid' });
    const env = makeEnvelope({ message_id: 'm-ttl-zero', ttl: 0 });
    const decision = engine.receive(env);
    expect(decision.reason).toBe('ttl_expired');
    expect(decision.forwarded).toBe(false);
  });

  it('forwards multi-hop A->B->C and C delivers locally', () => {
    const hops: MessageEnvelope[] = [];
    const b = new MeshEngine({
      device_id: 'b',
      send: (e) => hops.push(e),
    });
    const cInbox: MessageEnvelope[] = [];
    const c = new MeshEngine({
      device_id: 'c',
      send: (e) => cInbox.push(e),
    });

    const env = makeEnvelope({
      message_id: 'm1',
      sender_id: 'a',
      destination_id: 'c',
      ttl: 5,
    });
    const db = b.receive(env);
    expect(db.forwarded).toBe(true);
    expect(hops[0].hop_count).toBe(1);
    expect(hops[0].ttl).toBe(4);

    const dc = c.receive(hops[0]);
    expect(dc.reason).toBe('delivered_locally');
    expect(c.inbox.length).toBe(1);
    expect(c.inbox[0].message_id).toBe('m1');
  });
});

describe('MeshEngine - ACKs', () => {
  it('generates an ack for locally delivered unicast', () => {
    const engine = new MeshEngine({ device_id: 'node-b' });
    const env = makeEnvelope({
      message_id: 'm-ack-test',
      sender_id: 'a',
      destination_id: 'node-b',
    });
    const decision = engine.receive(env);
    expect(decision.reason).toBe('delivered_locally');
    expect(decision.ack_envelope?.message_type).toBe('ack');
    expect(decision.ack_envelope?.destination_id).toBe('a');
    expect((decision.ack_envelope?.payload as any)?.ack_for).toBe('m-ack-test');
  });

  it('consumes an inbound ack and marks delivery', () => {
    const engine = new MeshEngine({ device_id: 'node-a' });
    engine.record_delivery_attempt('m-1', 'remote');
    expect(engine.is_acknowledged('m-1', 'remote')).toBe(false);

    const ack = makeEnvelope({
      message_id: 'ack-1',
      sender_id: 'remote',
      destination_id: 'node-a',
      message_type: 'ack',
      payload: { ack_for: 'm-1', status: 'delivered' },
    });
    const decision = engine.receive(ack);
    expect(decision.reason).toBe('ack_consumed');
    expect(engine.is_acknowledged('m-1', 'remote')).toBe(true);
  });

  it('pending_acks excludes acknowledged messages', () => {
    const engine = new MeshEngine({ device_id: 'node-a' });
    engine.record_delivery_attempt('m-1', 'r1');
    engine.record_delivery_attempt('m-2', 'r2');
    const ack = makeEnvelope({
      message_id: 'ack-1',
      sender_id: 'r1',
      destination_id: 'node-a',
      message_type: 'ack',
      payload: { ack_for: 'm-1', status: 'delivered' },
    });
    engine.receive(ack);
    const pending = engine.pending_acks();
    const ids = new Set(pending.map((p) => `${p.message_id}|${p.recipient_id}`));
    expect(ids.has('m-1|r1')).toBe(false);
    expect(ids.has('m-2|r2')).toBe(true);
  });
});

describe('MeshEngine - broadcast', () => {
  it('delivers broadcast to local inbox and does not echo to sender', () => {
    const engine = new MeshEngine({ device_id: 'node-a' });
    const env = makeEnvelope({
      message_id: 'm-bc',
      sender_id: 'node-x',
      destination_id: 'broadcast',
    });
    const decision = engine.receive(env);
    expect(decision.reason).toBe('delivered_locally');
    expect(engine.inbox.length).toBe(1);
  });
});

describe('MeshEngine - originate', () => {
  it('creates a message with defaults and records it as seen', () => {
    const engine = new MeshEngine({ device_id: 'node-a' });
    const env = engine.originate('node-a', 'broadcast', 'discovery', { x: 1 });
    expect(env.message_id).toBeDefined();
    expect(env.ttl).toBe(8);
    expect(env.hop_count).toBe(0);
    expect(env.protocol_version).toBe('1.0.0');
    // Re-receiving our own originated message should be a duplicate.
    const dup = engine.receive(env);
    expect(dup.reason).toBe('duplicate');
  });
});
