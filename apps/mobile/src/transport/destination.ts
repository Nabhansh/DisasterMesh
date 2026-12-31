/**
 * DisasterMesh — active message destination and send validation.
 *
 * Stores the endpoint_id selected on NearbyDevicesScreen and validates that a
 * destination is selected and still connected before sending. Kept free of
 * native imports so it can be unit tested.
 */

import type { ConnectedDeviceNative, SendMessageOptions } from './types';

export interface MessageDestination {
  endpointId: string;
  deviceName: string;
}

export type SendFailureReason = 'no_destination' | 'disconnected' | 'send_failed';

export interface SendResult {
  ok: boolean;
  reason?: SendFailureReason;
  error?: string;
}

let activeDestination: MessageDestination | null = null;

/** Store the active message destination (or clear it with null). */
export function setActiveDestination(destination: MessageDestination | null): void {
  if (!destination || typeof destination.endpointId !== 'string' || destination.endpointId.length === 0) {
    activeDestination = null;
    return;
  }
  activeDestination = {
    endpointId: destination.endpointId,
    deviceName: destination.deviceName || destination.endpointId,
  };
}

/** Get the active message destination, if any. */
export function getActiveDestination(): MessageDestination | null {
  return activeDestination;
}

/** Clear the active message destination. */
export function clearActiveDestination(): void {
  activeDestination = null;
}

/** Build a destination from a connected device. Returns null for an invalid endpoint. */
export function selectConnectedDevice(device: ConnectedDeviceNative): MessageDestination | null {
  if (!device || typeof device.endpoint_id !== 'string' || device.endpoint_id.length === 0) {
    return null;
  }
  return {
    endpointId: device.endpoint_id,
    deviceName: device.device_id || device.endpoint_id,
  };
}

/** Navigation params for the messaging screen. */
export function buildMessagingParams(destination: MessageDestination): {
  destinationId: string;
  destinationName: string;
} {
  return {
    destinationId: destination.endpointId,
    destinationName: destination.deviceName,
  };
}

/** A usable destination is a real endpoint id, never empty and never broadcast. */
export function isUsableDestinationId(id: string | undefined | null): id is string {
  return typeof id === 'string' && id.length > 0 && id !== 'broadcast';
}

/** Check that a destination is selected and currently connected. */
export async function validateDestination(params: {
  destinationId?: string | null;
  getConnectedDevices: () => Promise<ConnectedDeviceNative[]>;
}): Promise<SendResult> {
  const { destinationId, getConnectedDevices } = params;
  if (!isUsableDestinationId(destinationId)) {
    return { ok: false, reason: 'no_destination' };
  }
  try {
    const devices = await getConnectedDevices();
    const found =
      Array.isArray(devices) && devices.some((d) => d.endpoint_id === destinationId);
    if (!found) {
      return { ok: false, reason: 'disconnected' };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'disconnected', error: (e as Error).message };
  }
}

/** Send a message to exactly one selected endpoint. Never sends to all devices. */
export async function sendToDestination(params: {
  destinationId?: string | null;
  message: string;
  sendMessage: (options: SendMessageOptions) => Promise<void>;
  getConnectedDevices: () => Promise<ConnectedDeviceNative[]>;
}): Promise<SendResult> {
  const check = await validateDestination({
    destinationId: params.destinationId,
    getConnectedDevices: params.getConnectedDevices,
  });
  if (!check.ok) {
    return check;
  }
  try {
    await params.sendMessage({
      endpoint_id: params.destinationId as string,
      message: params.message,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'send_failed', error: (e as Error).message };
  }
}
