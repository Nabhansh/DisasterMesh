/**
 * DisasterMesh mobile — shared message envelope types.
 *
 * Mirrors the shared protocol schema at protocol/schema.json so the mobile
 * client validates and handles the same envelope as the backend.
 *
 * The schema remains the single source of truth; these TypeScript types are a
 * typed projection of it for use in the mesh routing engine and persistence.
 */

export type MessageType =
  | 'emergency_report'
  | 'chat_message'
  | 'ack'
  | 'discovery'
  | 'sync'
  | 'keepalive';

export type MessageStatus =
  | 'created'
  | 'queued'
  | 'sent'
  | 'delivered'
  | 'acked'
  | 'failed'
  | 'expired';

export type MessageDirection = 'outgoing' | 'incoming';

export interface MessageEnvelope {
  message_id: string; // UUID v4 — used for duplicate suppression
  sender_id: string;
  destination_id: string; // device id or "broadcast"
  message_type: MessageType;
  timestamp: string; // ISO 8601 UTC
  ttl: number; // 0..255, hops
  hop_count: number; // 0..255
  payload: Record<string, unknown>;
  protocol_version: string; // "1.0.0"
  signature?: string;
}

export interface StoredMessage extends MessageEnvelope {
  status: MessageStatus;
  direction: MessageDirection;
  created_at: string;
  updated_at: string;
}

export interface OutgoingQueueEntry {
  queue_id?: number;
  message_id: string;
  next_attempt: string;
  attempts: number;
  max_attempts: number;
  backoff_sec: number;
  status: 'pending' | 'retry' | 'completed' | 'failed';
  created_at?: string;
  updated_at?: string;
}

export interface IncomingQueueEntry {
  queue_id?: number;
  message_id: string;
  status: 'pending' | 'processed' | 'failed';
  processed_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface DeliveryAck {
  ack_id?: number;
  ack_for: string;
  recipient_id: string;
  status: string;
  ack_timestamp: string;
  created_at?: string;
}

export interface DeviceInfo {
  device_id: string;
  device_name?: string;
  platform?: string;
  created_at?: string;
  updated_at?: string;
}

export interface ConnectedDevice {
  device_id: string;
  endpoint_id: string;
  connected_at: string;
}

export interface RoutingDecision {
  forwarded: boolean;
  reason: string; // 'delivered_locally' | 'forwarded' | 'duplicate' | 'ttl_expired' | 'ack_consumed' | 'no_destination'
  envelope?: MessageEnvelope;
  ack_envelope?: MessageEnvelope;
}
