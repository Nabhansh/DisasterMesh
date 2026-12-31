/**
 * DisasterMesh mobile transport bridge types (Phase 3, milestone 3C).
 *
 * Defines the contract between the React Native UI layer and the Kotlin
 * Turbo Native Module that wraps Google's Nearby Connections API
 * (P2P_CLUSTER strategy).
 *
 * The native module is responsible for real physical communication. The
 * TypeScript side never simulates a transport.
 */

export type NearbyStrategy = 'P2P_CLUSTER' | 'P2P_STAR' | 'P2P_POINT_TO_POINT';

export interface NativeTransportEvent {
  type:
    | 'onConnectionInitiated'
    | 'onConnectionResult'
    | 'onDisconnected'
    | 'onMessageReceived'
    | 'onEndpointFound'
    | 'onEndpointLost'
    | 'onError'
    | 'onFileTransferStarted'
    | 'onFileTransferProgress'
    | 'onFileTransferCompleted'
    | 'onFileTransferFailed'
    | 'onFileTransferCancelled'
    | 'onFileManifestReceived'
    | 'onFileReady'
    | 'onFileReceivedVerified';
  payload: Record<string, unknown>;
}

export interface ConnectedDeviceNative {
  device_id: string;
  endpoint_id: string;
  name?: string;
  connected_at: string;
}

export interface StartAdvertisingOptions {
  strategy?: NearbyStrategy;
  service_id: string;
}

export interface StartDiscoveryOptions {
  strategy?: NearbyStrategy;
  service_id: string;
}

export interface SendMessageOptions {
  endpoint_id: string;
  message: string; // JSON-serialized MessageEnvelope
}

export interface SendFileOptions {
  endpoint_id: string;
  local_file_path: string;
  transfer_id: string;
}

export interface CancelFileTransferOptions {
  endpoint_id: string;
  transfer_id: string;
}

export interface FileTransferManifest {
  protocol_version: string;
  message_id: string;
  attachment_id: string;
  transfer_id: string;
  sender_id: string;
  filename: string;
  mime_type: string;
  file_size: number;
  sha256: string;
  timestamp: string;
}

export interface FileTransferProgress {
  transfer_id: string;
  endpoint_id: string;
  bytes_transferred: number;
  total_bytes: number;
  percentage: number;
  direction: 'outgoing' | 'incoming';
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled';
}

export interface FileTransferEvent {
  type: 'fileTransferStarted' | 'fileTransferProgress' | 'fileTransferCompleted' | 'fileTransferFailed' | 'fileTransferCancelled' | 'fileManifestReceived' | 'fileReady' | 'fileReceivedVerified';
  payload: Record<string, unknown>;
}

export interface FileReceivedVerifiedAck {
  transfer_id: string;
  message_id: string;
  attachment_id: string;
  receiver_id: string;
  sha256: string;
  timestamp: string;
}
