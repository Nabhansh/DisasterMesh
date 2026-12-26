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
    | 'onError';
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
