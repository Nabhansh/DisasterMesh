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
  SendFileOptions,
  CancelFileTransferOptions,
  FileTransferEvent,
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
    (event: NativeTransportEvent) => {
      // Diagnostic logging for the native event pipeline. Never log message
      // bodies, file contents, or personal data — only type and endpoint id.
      console.log('[MeshTransportEvent] received:', JSON.stringify({
        type: event.type,
        endpoint_id: (event.payload as any)?.endpoint_id,
      }));
      if (!event || typeof event !== 'object' || typeof (event as any).type !== 'string') {
        console.warn('[MeshTransportEvent] invalid event shape:', JSON.stringify(event));
        return;
      }
      if ((event as any).payload == null || typeof (event as any).payload !== 'object') {
        console.warn('[MeshTransportEvent] invalid payload:', JSON.stringify(event));
        return;
      }
      listener(event);
    }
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

// ------------------------------------------------------------------ //
// File transfer
// ------------------------------------------------------------------ //

function toNativeFilePath(pathOrUri: string): string {
  if (typeof pathOrUri !== 'string' || !pathOrUri.startsWith('file://')) {
    return pathOrUri;
  }
  const stripped = pathOrUri.slice('file://'.length);
  try {
    return decodeURIComponent(stripped);
  } catch {
    return stripped;
  }
}

export async function sendFile(
  options: SendFileOptions
): Promise<void> {
  await MeshTransportNative.sendFile(
    options.endpoint_id,
    toNativeFilePath(options.local_file_path),
    options.transfer_id
  );
}

export async function cancelFileTransfer(
  options: CancelFileTransferOptions
): Promise<void> {
  await MeshTransportNative.cancelFileTransfer(
    options.endpoint_id,
    options.transfer_id
  );
}

export async function computeFileSha256(
  filePath: string
): Promise<string> {
  return (await MeshTransportNative.computeFileSha256(toNativeFilePath(filePath))) as string;
}

/** Associate the next incoming FILE payload from an endpoint with a transfer id. */
export async function prepareIncomingTransfer(
  endpoint_id: string,
  transfer_id: string
): Promise<void> {
  await MeshTransportNative.prepareIncomingTransfer(endpoint_id, transfer_id);
}

/** Subscribe to file transfer events from the native side. */
export function onFileTransferEvent(
  listener: (event: FileTransferEvent) => void
): { remove: () => void } {
  if (!eventEmitter) {
    return { remove: () => {} };
  }
  const subscription = eventEmitter.addListener(
    'MeshTransportEvent',
    (event: NativeTransportEvent) => {
      if (!event || typeof event !== 'object' || typeof (event as any).type !== 'string') {
        return;
      }
      const type = (event as any).type as string;
      if (
        type === 'onFileTransferStarted' ||
        type === 'onFileTransferProgress' ||
        type === 'onFileTransferCompleted' ||
        type === 'onFileTransferFailed' ||
        type === 'onFileTransferCancelled' ||
        type === 'onFileManifestReceived' ||
        type === 'onFileReady'
      ) {
        const normalizedType = type.replace(/^on/, '').replace(/^[A-Z]/, (c) => c.toLowerCase());
        listener({
          type: normalizedType as FileTransferEvent['type'],
          payload: (event as any).payload || {},
        });
      }
    }
  );
  return { remove: () => subscription.remove() };
}

export const transportBridge = {
  computeFileSha256,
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
  sendFile,
  cancelFileTransfer,
  prepareIncomingTransfer,
  onTransportEvent,
  onFileTransferEvent,
};

export default transportBridge;
