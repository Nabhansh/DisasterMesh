/**
 * DisasterMesh — connected-device destination selection tests.
 *
 * Covers selecting a connected device, passing the endpoint ID through
 * navigation, sending to the selected endpoint, rejecting sends without a
 * destination, and handling a disconnected destination.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import {
  setActiveDestination,
  getActiveDestination,
  clearActiveDestination,
  selectConnectedDevice,
  buildMessagingParams,
  sendToDestination,
} from '../transport/destination';
import type { ConnectedDeviceNative } from '../transport/types';

const oppo: ConnectedDeviceNative = {
  endpoint_id: 'U7H1',
  device_id: 'B4UU',
  connected_at: '2026-01-01T00:00:00.000Z',
};

const samsung: ConnectedDeviceNative = {
  endpoint_id: 'X9Z2',
  device_id: 'A70',
  connected_at: '2026-01-01T00:00:00.000Z',
};

beforeEach(() => {
  clearActiveDestination();
});

describe('destination selection', () => {
  it('selects a connected device and stores its endpoint_id as active destination', () => {
    const destination = selectConnectedDevice(oppo);
    expect(destination).toEqual({ endpointId: 'U7H1', deviceName: 'B4UU' });
    setActiveDestination(destination);
    expect(getActiveDestination()).toEqual({ endpointId: 'U7H1', deviceName: 'B4UU' });
  });

  it('rejects a connected device without an endpoint_id', () => {
    expect(selectConnectedDevice({ ...oppo, endpoint_id: '' })).toBeNull();
  });

  it('passes the endpoint ID and device name through navigation params', () => {
    const destination = selectConnectedDevice(oppo)!;
    expect(buildMessagingParams(destination)).toEqual({
      destinationId: 'U7H1',
      destinationName: 'B4UU',
    });
  });
});

describe('sending to the selected endpoint', () => {
  it('sends only to the selected endpoint_id', async () => {
    const sendMessage = jest.fn(async () => {});
    const getConnectedDevices = jest.fn(async () => [oppo, samsung]);
    const destination = selectConnectedDevice(oppo)!;
    setActiveDestination(destination);

    const result = await sendToDestination({
      destinationId: getActiveDestination()!.endpointId,
      message: '{"payload":{"text":"hello"}}',
      sendMessage,
      getConnectedDevices,
    });

    expect(result.ok).toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({
      endpoint_id: 'U7H1',
      message: '{"payload":{"text":"hello"}}',
    });
  });

  it('rejects a send when no destination is selected', async () => {
    const sendMessage = jest.fn(async () => {});
    const getConnectedDevices = jest.fn(async () => [oppo]);

    const empty = await sendToDestination({
      destinationId: '',
      message: 'x',
      sendMessage,
      getConnectedDevices,
    });
    const missing = await sendToDestination({
      destinationId: undefined,
      message: 'x',
      sendMessage,
      getConnectedDevices,
    });
    const broadcast = await sendToDestination({
      destinationId: 'broadcast',
      message: 'x',
      sendMessage,
      getConnectedDevices,
    });

    expect(empty).toEqual({ ok: false, reason: 'no_destination' });
    expect(missing).toEqual({ ok: false, reason: 'no_destination' });
    expect(broadcast).toEqual({ ok: false, reason: 'no_destination' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('rejects a send when the destination is disconnected', async () => {
    const sendMessage = jest.fn(async () => {});
    const getConnectedDevices = jest.fn(async () => [samsung]);

    const result = await sendToDestination({
      destinationId: 'U7H1',
      message: 'x',
      sendMessage,
      getConnectedDevices,
    });

    expect(result).toEqual({ ok: false, reason: 'disconnected' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('reports a native send failure without throwing', async () => {
    const sendMessage = jest.fn(async () => {
      throw new Error('endpoint not connected');
    });
    const getConnectedDevices = jest.fn(async () => [oppo]);

    const result = await sendToDestination({
      destinationId: 'U7H1',
      message: 'x',
      sendMessage,
      getConnectedDevices,
    });

    expect(result).toEqual({ ok: false, reason: 'send_failed', error: 'endpoint not connected' });
  });
});
