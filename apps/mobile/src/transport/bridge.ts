/**
 * DisasterMesh mobile transport bridge (Phase 3, milestone 3C).
 *
 * Bridges React Native to the MeshTransport legacy native module
 * (ReactContextBaseJavaModule, isTurboModule = false) that drives Google's
 * Nearby Connections API (P2P_CLUSTER). The legacy module runs through the
 * React Native New Architecture interoperability layer; it is NOT a fully
 * implemented Turbo Native Module. All functions map to real physical
 * communication — there is no simulated transport here.
 *
 * Future Turbo Native Module migration (tracked separately, milestone 3C;
 * requires Android Studio + Android SDK):
 *   1. Add a Codegen spec (MeshTransportModule.js) defining the typed API.
 *   2. Run `npx react-native codegen` to generate the TurboModule interface.
 *   3. Implement MeshTransportModule.kt against the generated interface.
 *   4. Set isTurboModule = true in MeshTransportPackage and register via the
 *      New Architecture entry.
 *
 * Until the native module is built and the app is compiled, these functions
 * throw a clear error explaining what is missing. They never fall back to a
 * simulated transport.
 */

import { NativeModules, NativeEventEmitter, Platform } from 'react-native';
import type {
  NativeTransportEvent,
  ConnectedDeviceNative,
  StartAdvertisingOptions,
  StartDiscoveryOptions,
  SendMessageOptions,
} from './types';

const MODULE_NAME = 'MeshTransport';

/** The native module (available only after a successful Gradle build). */
const MeshTransportNative =
  (NativeModules as any)[MODULE_NAME] ??
  (() => {
    throw new Error(
      `${MODULE_NAME} native module not available. The Kotlin Turbo Native Module ` +
        'has not been compiled. Install the Android SDK, Kotlin, and Gradle, then ' +
        'build the app (see PHASE3_PLAN.md milestone 3C).'
    );
  })();

/** Event emitter for connection-level events from the native side. */
const eventEmitter =
  Platform.OS === 'android' ? new NativeEventEmitter(MeshTransportNative) : null;

/** Subscribe to native transport events. */
export function onTransportEvent(
  listener: (event: NativeTransportEvent) => void
): { remove: () => void } {
  if (!eventEmitter) {
    return { remove: () => {} };
  }
  const subscription = eventEmitter.addListener(
    'MeshTransportEvent',
    (event: NativeTransportEvent) => listener(event)
  );
  return { remove: () => subscription.remove() };
}

// ------------------------------------------------------------------ //
// Advertising / discovery
// ------------------------------------------------------------------ //

export async function startAdvertising(
  options: StartAdvertisingOptions
): Promise<void> {
  await MeshTransportNative.startAdvertising(
    options.strategy ?? 'P2P_CLUSTER',
    options.service_id
  );
}

export async function stopAdvertising(): Promise<void> {
  await MeshTransportNative.stopAdvertising();
}

export async function startDiscovery(
  options: StartDiscoveryOptions
): Promise<void> {
  await MeshTransportNative.startDiscovery(
    options.strategy ?? 'P2P_CLUSTER',
    options.service_id
  );
}

export async function stopDiscovery(): Promise<void> {
  await MeshTransportNative.stopDiscovery();
}

// ------------------------------------------------------------------ //
// Connection management
// ------------------------------------------------------------------ //

export async function requestConnection(endpoint_id: string): Promise<void> {
  await MeshTransportNative.requestConnection(endpoint_id);
}

export async function acceptConnection(endpoint_id: string): Promise<void> {
  await MeshTransportNative.acceptConnection(endpoint_id);
}

export async function rejectConnection(endpoint_id: string): Promise<void> {
  await MeshTransportNative.rejectConnection(endpoint_id);
}

export async function disconnect(endpoint_id: string): Promise<void> {
  await MeshTransportNative.disconnect(endpoint_id);
}

export async function getConnectedDevices(): Promise<ConnectedDeviceNative[]> {
  return (await MeshTransportNative.getConnectedDevices()) as ConnectedDeviceNative[];
}

// ------------------------------------------------------------------ //
// Messaging
// ------------------------------------------------------------------ //

export async function sendMessage(
  options: SendMessageOptions
): Promise<void> {
  await MeshTransportNative.sendMessage(options.endpoint_id, options.message);
}

export const transportBridge = {
  startAdvertising,
  stopAdvertising,
  startDiscovery,
  stopDiscovery,
  requestConnection,
  acceptConnection,
  rejectConnection,
  disconnect,
  getConnectedDevices,
  sendMessage,
  onTransportEvent,
};

export default transportBridge;
