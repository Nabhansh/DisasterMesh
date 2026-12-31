/**
 * DisasterMesh — Nearby Connections transport audit regression tests.
 *
 * Source-level checks for the verified defects fixed in the readiness audit,
 * plus pure-logic tests for the new helper. No real Nearby hardware involved.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect } from '@jest/globals';
import { isFileTransferEnvelope } from '../messaging/helpers';
import type { MessageEnvelope } from '../types';

const root = path.resolve(__dirname, '../..');
const kotlinPath = path.join(
  root,
  'android/app/src/main/java/com/disastermesh/meshtransport/MeshTransportModule.kt'
);
const kotlinSource = fs.readFileSync(kotlinPath, 'utf8');
const manifestSource = fs.readFileSync(
  path.join(root, 'android/app/src/main/AndroidManifest.xml'),
  'utf8'
);
const appSource = fs.readFileSync(path.join(root, 'App.tsx'), 'utf8');

describe('Nearby transport audit: connection lifecycle', () => {
  it('does not mark the endpoint connected inside onConnectionInitiated', () => {
    const start = kotlinSource.indexOf('override fun onConnectionInitiated');
    const end = kotlinSource.indexOf('override fun onConnectionResult');
    const body = kotlinSource.slice(start, end);
    expect(body).not.toMatch(/connectedDevices\[endpointId\]\s*=\s*deviceId/);
    expect(body).toContain('pendingEndpointNames[endpointId] = deviceId');
  });

  it('preserves the advertised endpoint name as device_id on connection result', () => {
    const start = kotlinSource.indexOf('override fun onConnectionResult');
    const end = kotlinSource.indexOf('override fun onDisconnected');
    const body = kotlinSource.slice(start, end);
    expect(body).toContain('pendingEndpointNames.remove(endpointId)');
    expect(body).toContain('connectedDevices[endpointId] = deviceId');
    expect(body).not.toMatch(/connectedDevices\[endpointId\]\s*=\s*endpointId/);
  });

  it('does not clear connection state when an endpoint is lost from discovery', () => {
    const start = kotlinSource.indexOf('override fun onEndpointLost');
    const body = kotlinSource.slice(start, start + 320);
    expect(body).not.toContain('connectedDevices.remove(endpointId)');
    expect(body).not.toContain('messageListeners.remove(endpointId)');
  });

  it('fails active transfers on disconnect', () => {
    const start = kotlinSource.indexOf('override fun onDisconnected');
    const end = kotlinSource.indexOf('override fun onEndpointLost');
    const body = kotlinSource.slice(start, end);
    expect(body).toContain('failTransfersForEndpoint(endpointId, "Disconnected")');
  });
});

describe('Nearby transport audit: cancellation and partial files', () => {
  it('does not delete every received_* file on cancel', () => {
    expect(kotlinSource).not.toMatch(/listFiles\(\)\?\.forEach\s*\{\s*f\s*->\s*\n\s*if\s*\(f\.name\.startsWith\("received_"\)\)/);
  });

  it('cleans up a partial file on copy failure', () => {
    expect(kotlinSource).toContain('if (destFile.exists()) destFile.delete()');
  });

  it('deletes only the owned partial incoming file on cancel', () => {
    expect(kotlinSource).toContain('incomingTransferPayloads.remove(transferId)');
    expect(kotlinSource).toContain('deleteReceivedPayloadFile(incomingPayloadId)');
  });
});

describe('Nearby transport audit: payload id correlation and cleanup', () => {
  it('records incoming transfer id to payload id mapping on receive', () => {
    expect(kotlinSource).toContain('incomingTransferPayloads[associatedTransferId] = payloadId');
  });

  it('cleans incoming payload maps on failure, cancel and completion', () => {
    expect(kotlinSource).toContain('incomingTransferPayloads.remove(incomingTransferId)');
    expect(kotlinSource).toContain('incomingPayloadUris.remove(payloadId)');
    expect(kotlinSource).toContain('lastProgressEmit.remove(payloadId.toString())');
  });

  it('guards against oversized BYTES payloads', () => {
    expect(kotlinSource).toContain('if (bytes.size > 262144)');
  });
});

describe('Nearby transport audit: permissions', () => {
  it('declares ACCESS_FINE_LOCATION on all supported API levels', () => {
    expect(manifestSource).not.toMatch(/ACCESS_FINE_LOCATION" android:minSdkVersion="29"/);
    expect(manifestSource).toContain('ACCESS_FINE_LOCATION" android:maxSdkVersion="32"');
  });
});

describe('Nearby transport audit: protocol envelopes', () => {
  it('App.tsx skips persisting file protocol envelopes as chat messages', () => {
    expect(appSource).toContain('isFileTransferEnvelope(envelope)');
    expect(appSource).toContain('if (isFileTransferEnvelope(envelope)) return;');
  });

  it('isFileTransferEnvelope identifies manifest, ready and verified envelopes', () => {
    const manifestEnvelope = {
      message_id: 'm',
      sender_id: 's',
      destination_id: 'd',
      message_type: 'chat_message',
      timestamp: 't',
      ttl: 8,
      hop_count: 0,
      payload: { type: 'file_manifest', manifest: { x: 1 } },
      protocol_version: '1.0.0',
    } as MessageEnvelope;
    const readyEnvelope = {
      ...manifestEnvelope,
      payload: { type: 'file_ready', transfer_id: 't' },
    } as MessageEnvelope;
    const verifiedEnvelope = {
      ...manifestEnvelope,
      payload: { type: 'file_received_verified', transfer_id: 't' },
    } as MessageEnvelope;
    const textEnvelope = {
      ...manifestEnvelope,
      payload: { text: 'hi' },
    } as MessageEnvelope;

    expect(isFileTransferEnvelope(manifestEnvelope)).toBe(true);
    expect(isFileTransferEnvelope(readyEnvelope)).toBe(true);
    expect(isFileTransferEnvelope(verifiedEnvelope)).toBe(true);
    expect(isFileTransferEnvelope(textEnvelope)).toBe(false);
    expect(isFileTransferEnvelope(null)).toBe(false);
  });
});
