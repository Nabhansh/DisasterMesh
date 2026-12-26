/**
 * DisasterMesh mobile mesh routing engine.
 *
 * Implements the Phase 1 routing semantics on the device:
 *  - Duplicate suppression (message ID dedup)
 *  - TTL decrementing + hop count incrementing on forward
 *  - Local delivery for unicast-to-self and broadcast
 *  - ACK generation for locally delivered unicast messages
 *  - Delivery-state tracking (acks pending / received)
 *
 * Transport-agnostic: the engine hands envelopes to a caller-supplied ``send``
 * callback. It does not know about Bluetooth, Wi-Fi, or Nearby Connections.
 *
 * ACKs can return to the original sender through intermediate devices because
 * each hop generates an ACK addressed back to the original sender when the
 * message is delivered locally; that ACK itself is then routed (possibly
 * multi-hop) back toward the originator.
 */

import {
  MessageEnvelope,
  MessageStatus,
  MessageType as MessageTypeEnum,
  RoutingDecision,
} from '../types';

/** Runtime message-type values (mirrors the shared schema enum). */
export const MessageType = {
  EMERGENCY_REPORT: 'emergency_report',
  CHAT_MESSAGE: 'chat_message',
  ACK: 'ack',
  DISCOVERY: 'discovery',
  SYNC: 'sync',
  KEEPALIVE: 'keepalive',
} as const;

export interface DeliveryState {
  message_id: string;
  recipient_id: string;
  acknowledged: boolean;
  ack_timestamp?: string;
  attempts: number;
  last_attempt_timestamp?: string;
}

export interface MeshEngineOptions {
  /** This device's unique identifier. */
  device_id: string;
  /** Default TTL for messages originated here. */
  ttl_default?: number;
  /** Bounded dedup window for recent message IDs (in memory). */
  dedup_window?: number;
  /** Callback invoked when an envelope should be sent over the transport. */
  send?: (envelope: MessageEnvelope) => void;
}

export class MeshEngine {
  public readonly device_id: string;
  public readonly ttl_default: number;
  public readonly dedup_window: number;
  public send?: (envelope: MessageEnvelope) => void;

  // Duplicate suppression: message IDs already processed by this device.
  private readonly _seen: string[] = [];
  private readonly _seen_set = new Set<string>();

  // Delivery state: (message_id, recipient_id) -> DeliveryState
  private readonly _delivery = new Map<string, DeliveryState>();

  // Local inbox: messages delivered to this device.
  public readonly inbox: MessageEnvelope[] = [];

  constructor(options: MeshEngineOptions) {
    this.device_id = options.device_id;
    this.ttl_default = options.ttl_default ?? 8;
    this.dedup_window = options.dedup_window ?? 4096;
    this.send = options.send;
  }

  // ------------------------------------------------------------------ //
  // Duplicate suppression
  // ------------------------------------------------------------------ //
  private _is_duplicate(message_id: string): boolean {
    return this._seen_set.has(message_id);
  }

  private _record_seen(message_id: string): void {
    if (this._seen_set.has(message_id)) return;
    this._seen.push(message_id);
    this._seen_set.add(message_id);
    if (this._seen.length > this.dedup_window) {
      const old = this._seen.shift();
      if (old) this._seen_set.delete(old);
    }
  }

  /** Record a batch of previously-seen message IDs (e.g. after restart from durable store). */
  record_seen_batch(message_ids: string[]): void {
    for (const id of message_ids) this._record_seen(id);
  }

  /** Get all currently-tracked seen message IDs (for persistence). */
  get_seen_ids(): string[] {
    return [...this._seen];
  }

  // ------------------------------------------------------------------ //
  // Public API
  // ------------------------------------------------------------------ //
  receive(envelope: MessageEnvelope): RoutingDecision {
    // 1. Reject messages addressed to nobody meaningful.
    if (!envelope.destination_id) {
      return { forwarded: false, reason: 'no_destination', envelope };
    }

    // 2. Duplicate suppression.
    if (this._is_duplicate(envelope.message_id)) {
      return { forwarded: false, reason: 'duplicate', envelope };
    }
    this._record_seen(envelope.message_id);

    // 3. TTL check — drop at 0 (decrement happens on forward).
    if (envelope.ttl <= 0) {
      return { forwarded: false, reason: 'ttl_expired', envelope };
    }

    const is_for_me = envelope.destination_id === this.device_id;
    const is_broadcast = envelope.destination_id === 'broadcast';

    // 4a. Inbound ACK — update delivery state, do not forward.
    if (
      is_for_me &&
      envelope.message_type === MessageType.ACK
    ) {
      this._handle_inbound_ack(envelope);
      return { forwarded: false, reason: 'ack_consumed', envelope };
    }

    let ack_envelope: MessageEnvelope | undefined;
    if (is_for_me || is_broadcast) {
      // 4b. Deliver to local inbox; generate an ACK for unicast delivery.
      this.inbox.push(envelope);
      if (is_for_me && envelope.message_type !== MessageType.ACK) {
        ack_envelope = this._make_ack(envelope);
      }
      return {
        forwarded: true,
        reason: 'delivered_locally',
        envelope,
        ack_envelope,
      };
    }

    // 5. Forward to neighbors (multi-hop). Decrement TTL, increment hop_count.
    const forwarded_envelope: MessageEnvelope = {
      message_id: envelope.message_id,
      sender_id: envelope.sender_id,
      destination_id: envelope.destination_id,
      message_type: envelope.message_type as MessageTypeEnum,
      timestamp: envelope.timestamp,
      ttl: envelope.ttl - 1,
      hop_count: envelope.hop_count + 1,
      payload: envelope.payload,
      protocol_version: envelope.protocol_version,
      signature: envelope.signature,
    };
    if (this.send) {
      this.send(forwarded_envelope);
    }
    return { forwarded: true, reason: 'forwarded', envelope: forwarded_envelope };
  }

  /** Originate a new message from this device. */
  originate(
    sender_id: string,
    destination_id: string,
    message_type: MessageTypeEnum,
    payload: Record<string, unknown>,
    ttl?: number
  ): MessageEnvelope {
    const envelope: MessageEnvelope = {
      message_id: this._new_message_id(),
      sender_id,
      destination_id,
      message_type,
      timestamp: new Date().toISOString(),
      ttl: ttl ?? this.ttl_default,
      hop_count: 0,
      payload,
      protocol_version: '1.0.0',
    };
    this._record_seen(envelope.message_id);
    if (destination_id === this.device_id) {
      this.inbox.push(envelope);
      return envelope;
    }
    if (this.send) {
      this.send(envelope);
    }
    return envelope;
  }

  /** Build and (optionally) send an acknowledgement for ``original``. */
  send_ack(original: MessageEnvelope): MessageEnvelope {
    const ack = this._make_ack(original);
    if (this.send) {
      this.send(ack);
    }
    return ack;
  }

  /** Record that a delivery attempt was made (for retry tracking). */
  record_delivery_attempt(message_id: string, recipient_id: string): DeliveryState {
    const key = `${message_id}|${recipient_id}`;
    let state = this._delivery.get(key);
    if (!state) {
      state = { message_id, recipient_id, acknowledged: false, attempts: 0 };
      this._delivery.set(key, state);
    }
    state.attempts += 1;
    state.last_attempt_timestamp = new Date().toISOString();
    return state;
  }

  /** Whether a message has been acknowledged by a recipient. */
  is_acknowledged(message_id: string, recipient_id: string): boolean {
    const state = this._delivery.get(`${message_id}|${recipient_id}`);
    return Boolean(state && state.acknowledged);
  }

  /** Delivery states awaiting acknowledgement (caller may retry these). */
  pending_acks(): DeliveryState[] {
    return [...this._delivery.values()].filter((s) => !s.acknowledged);
  }

  // ------------------------------------------------------------------ //
  // Internal helpers
  // ------------------------------------------------------------------ //
  private _new_message_id(): string {
    return crypto.randomUUID?.() ?? `dm-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  private _make_ack(original: MessageEnvelope): MessageEnvelope {
    return {
      message_id: this._new_message_id(),
      sender_id: this.device_id,
      destination_id: original.sender_id,
      message_type: MessageType.ACK,
      timestamp: new Date().toISOString(),
      ttl: this.ttl_default,
      hop_count: 0,
      payload: { ack_for: original.message_id, status: 'delivered' },
      protocol_version: original.protocol_version,
    };
  }

  private _handle_inbound_ack(ack: MessageEnvelope): void {
    const ack_for = (ack.payload as Record<string, unknown> | undefined)?.ack_for as string | undefined;
    if (!ack_for) return;
    const key = `${ack_for}|${ack.sender_id}`;
    let state = this._delivery.get(key);
    if (!state) {
      state = { message_id: ack_for, recipient_id: ack.sender_id, acknowledged: false, attempts: 0 };
      this._delivery.set(key, state);
    }
    state.acknowledged = true;
    state.ack_timestamp = ack.timestamp;
  }
}
