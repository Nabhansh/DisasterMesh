/**
 * DisasterMesh — attachment send flow regression tests.
 *
 * Behavioral tests cover the pure transfer protocol helpers used by the
 * screen. Source checks verify the wiring in MessagingScreen, the JS bridge
 * and the Kotlin native module.
 */

import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect } from '@jest/globals';
import {
  computeSendButtonDisabled,
  isValidSha256,
  localPathFromUri,
  buildFileManifestEnvelope,
  extractManifest,
  buildFileReadyEnvelope,
  buildFileReceivedVerifiedEnvelope,
  parseTransferControl,
  sendFileOnFileReady,
} from '../messaging/attachmentFlow';
import type { FileTransferManifest, SendFileOptions } from '../transport/types';

const root = path.resolve(__dirname, '../..');
const screenSource = fs.readFileSync(path.join(root, 'src/screens/MessagingScreen.tsx'), 'utf8');
const bridgeSource = fs.readFileSync(path.join(root, 'src/transport/bridge.ts'), 'utf8');
const kotlinSource = fs.readFileSync(
  path.join(
    root,
    'android/app/src/main/java/com/disastermesh/meshtransport/MeshTransportModule.kt'
  ),
  'utf8'
);

const validSha = 'a'.repeat(64);

const validManifest: FileTransferManifest = {
  protocol_version: '1.0.0',
  message_id: 'dm-msg-1',
  attachment_id: 'att-1',
  transfer_id: 'transfer-1',
  sender_id: 'device-a',
  filename: 'photo.jpg',
  mime_type: 'image/jpeg',
  file_size: 2048,
  sha256: validSha,
  timestamp: '2026-12-31T10:00:00.000Z',
};

describe('send button conditions', () => {
  it('enables Send for a selected attachment with an empty text input', () => {
    const disabled = computeSendButtonDisabled({
      isSending: false,
      destinationId: 'endpoint-1',
      destinationConnected: true,
      hasAttachment: true,
      input: '',
      transferStatus: 'pending',
    });
    expect(disabled).toBe(false);
  });

  it('keeps Send enabled after a failed transfer so it can be retried', () => {
    expect(
      computeSendButtonDisabled({
        isSending: false,
        destinationId: 'endpoint-1',
        destinationConnected: true,
        hasAttachment: true,
        input: '',
        transferStatus: 'failed',
      })
    ).toBe(false);
  });

  it('disables Send while a transfer is active', () => {
    for (const status of ['manifest_sent', 'file_sent', 'completed']) {
      expect(
        computeSendButtonDisabled({
          isSending: false,
          destinationId: 'endpoint-1',
          destinationConnected: true,
          hasAttachment: true,
          input: '',
          transferStatus: status,
        })
      ).toBe(true);
    }
  });

  it('disables Send for empty input without an attachment', () => {
    expect(
      computeSendButtonDisabled({
        isSending: false,
        destinationId: 'endpoint-1',
        destinationConnected: true,
        hasAttachment: false,
        input: '   ',
        transferStatus: null,
      })
    ).toBe(true);
  });

  it('disables Send while sending (loading indicator)', () => {
    expect(
      computeSendButtonDisabled({
        isSending: true,
        destinationId: 'endpoint-1',
        destinationConnected: true,
        hasAttachment: true,
        input: '',
        transferStatus: 'pending',
      })
    ).toBe(true);
  });

  it('screen invokes the attachment branch when an attachment exists', () => {
    expect(screenSource).toMatch(/if\s*\(\s*attachment\s*\)\s*\{/);
    expect(screenSource).toContain('computeSendButtonDisabled({');
  });
});

describe('attachment validation', () => {
  it('accepts a 64-character hexadecimal SHA-256', () => {
    expect(isValidSha256(validSha)).toBe(true);
    expect(isValidSha256('ABCDEF0123456789'.repeat(4))).toBe(true);
  });

  it('rejects missing or malformed SHA-256 values', () => {
    expect(isValidSha256('')).toBe(false);
    expect(isValidSha256(undefined)).toBe(false);
    expect(isValidSha256('abc')).toBe(false);
    expect(isValidSha256('sha256-' + validSha.slice(7))).toBe(false);
    expect(isValidSha256('g'.repeat(64))).toBe(false);
  });

  it('blocks sending and shows a visible error for invalid SHA-256', () => {
    expect(screenSource).toContain('Invalid attachment');
    expect(screenSource).toContain('isValidSha256(sha256)');
  });

  it('shows a visible error for a missing destination', () => {
    expect(screenSource).toContain("Alert.alert('No destination'");
  });

  it('shows a visible error for a missing local file', () => {
    expect(screenSource).toContain('Attachment missing');
  });

  it('does not swallow errors in the picker flow', () => {
    expect(screenSource).toContain("'Checksum failed'");
    expect(screenSource).toContain("Alert.alert('Attachment not saved'");
  });
});

describe('local file path handling', () => {
  it('converts a file:// URI to a filesystem path for the native bridge', () => {
    expect(localPathFromUri('file:///data/user/0/app/files/attachments/a.jpg')).toBe(
      '/data/user/0/app/files/attachments/a.jpg'
    );
    expect(localPathFromUri('file:///data/user/0/app/files/photo%20one.jpg')).toBe(
      '/data/user/0/app/files/photo one.jpg'
    );
  });

  it('leaves plain paths unchanged', () => {
    expect(localPathFromUri('/data/user/0/app/files/a.jpg')).toBe('/data/user/0/app/files/a.jpg');
  });
});

describe('manifest protocol envelopes', () => {
  it('puts the manifest inside payload.manifest', () => {
    const envelope = buildFileManifestEnvelope({
      manifest: validManifest,
      messageId: validManifest.message_id,
      senderId: 'device-a',
      destinationId: 'endpoint-1',
    });
    expect(envelope.message_type).toBe('chat_message');
    expect(envelope.payload.type).toBe('file_manifest');
    expect((envelope.payload as any).manifest).toEqual(validManifest);
    expect(extractManifest(envelope)).toEqual(validManifest);
  });

  it('rejects envelopes without payload.manifest', () => {
    const envelope = buildFileManifestEnvelope({
      manifest: validManifest,
      messageId: validManifest.message_id,
      senderId: 'device-a',
      destinationId: 'endpoint-1',
    });
    envelope.payload = { text: 'hello', type: 'file_manifest' };
    expect(extractManifest(envelope)).toBeNull();
  });

  it('receiver sends FILE_READY as an envelope with the matching transfer_id', () => {
    const envelope = buildFileReadyEnvelope({
      transferId: 'transfer-1',
      messageId: 'dm-ready-1',
      senderId: 'device-b',
      destinationId: 'endpoint-1',
    });
    expect(envelope.message_id).toBe('dm-ready-1');
    expect(envelope.sender_id).toBe('device-b');
    expect(envelope.message_type).toBe('chat_message');
    expect(envelope.protocol_version).toBe('1.0.0');
    expect((envelope.payload as any).type).toBe('file_ready');
    expect((envelope.payload as any).transfer_id).toBe('transfer-1');
  });

  it('receiver sends FILE_RECEIVED_VERIFIED as an envelope', () => {
    const envelope = buildFileReceivedVerifiedEnvelope({
      transferId: 'transfer-1',
      attachmentId: 'att-1',
      sha256: validSha,
      messageId: 'dm-verified-1',
      senderId: 'device-b',
      destinationId: 'endpoint-1',
    });
    expect((envelope.payload as any).type).toBe('file_received_verified');
    expect((envelope.payload as any).transfer_id).toBe('transfer-1');
    expect((envelope.payload as any).attachment_id).toBe('att-1');
  });

  it('sender parses enveloped FILE_READY and verified control messages', () => {
    const ready = buildFileReadyEnvelope({
      transferId: 'transfer-1',
      messageId: 'dm-ready-2',
      senderId: 'device-b',
      destinationId: 'endpoint-1',
    });
    expect(parseTransferControl(JSON.stringify(ready), ready)).toEqual({
      type: 'file_ready',
      transfer_id: 'transfer-1',
      attachment_id: undefined,
      sha256: undefined,
    });

    const verified = buildFileReceivedVerifiedEnvelope({
      transferId: 'transfer-1',
      attachmentId: 'att-1',
      sha256: validSha,
      messageId: 'dm-verified-2',
      senderId: 'device-b',
      destinationId: 'endpoint-1',
    });
    const parsed = parseTransferControl(JSON.stringify(verified), verified);
    expect(parsed?.type).toBe('file_received_verified');
    expect(parsed?.transfer_id).toBe('transfer-1');
  });

  it('also accepts legacy raw JSON transfer control messages', () => {
    const raw = JSON.stringify({ type: 'file_ready', transfer_id: 'transfer-9' });
    expect(parseTransferControl(raw, null)).toEqual({
      type: 'file_ready',
      transfer_id: 'transfer-9',
      attachment_id: undefined,
      sha256: undefined,
    });
  });
});

describe('FILE_READY triggers native sendFile()', () => {
  it('calls sendFile with the correct endpoint, normalized path and transfer id', async () => {
    const calls: SendFileOptions[] = [];
    const stages: string[] = [];
    const outcome = await sendFileOnFileReady({
      transferId: 'transfer-1',
      endpointId: 'endpoint-1',
      pending: {
        transferId: 'transfer-1',
        endpointId: 'endpoint-1',
        localPath: 'file:///data/user/0/app/files/attachments/a.jpg',
        status: 'manifest_sent',
      },
      sendFile: async (options) => {
        calls.push(options);
      },
      onStage: (stage) => stages.push(stage),
    });
    expect(outcome.ok).toBe(true);
    expect(calls).toEqual([
      {
        endpoint_id: 'endpoint-1',
        local_file_path: '/data/user/0/app/files/attachments/a.jpg',
        transfer_id: 'transfer-1',
      },
    ]);
    expect(stages).toContain('FILE_TRANSFER_STARTED');
  });

  it('rejects a FILE_READY that does not match the pending transfer', async () => {
    let called = false;
    const outcome = await sendFileOnFileReady({
      transferId: 'transfer-other',
      endpointId: 'endpoint-1',
      pending: {
        transferId: 'transfer-1',
        endpointId: 'endpoint-1',
        localPath: '/data/a.jpg',
        status: 'manifest_sent',
      },
      sendFile: async () => {
        called = true;
      },
    });
    expect(called).toBe(false);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain('No pending transfer');
  });

  it('rejects a FILE_READY from a different endpoint', async () => {
    let called = false;
    const outcome = await sendFileOnFileReady({
      transferId: 'transfer-1',
      endpointId: 'endpoint-2',
      pending: {
        transferId: 'transfer-1',
        endpointId: 'endpoint-1',
        localPath: '/data/a.jpg',
        status: 'manifest_sent',
      },
      sendFile: async () => {
        called = true;
      },
    });
    expect(called).toBe(false);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain('different device');
  });

  it('does not send the file twice on a duplicate FILE_READY', async () => {
    let calls = 0;
    const outcome = await sendFileOnFileReady({
      transferId: 'transfer-1',
      endpointId: 'endpoint-1',
      pending: {
        transferId: 'transfer-1',
        endpointId: 'endpoint-1',
        localPath: '/data/a.jpg',
        status: 'file_sent',
      },
      sendFile: async () => {
        calls += 1;
      },
    });
    expect(calls).toBe(0);
    expect(outcome).toEqual({ ok: true, duplicate: true });
  });

  it('displays native sendFile() rejection', async () => {
    const outcome = await sendFileOnFileReady({
      transferId: 'transfer-1',
      endpointId: 'endpoint-1',
      pending: {
        transferId: 'transfer-1',
        endpointId: 'endpoint-1',
        localPath: '/data/a.jpg',
        status: 'manifest_sent',
      },
      sendFile: async () => {
        throw new Error('File does not exist or cannot be read');
      },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe('File does not exist or cannot be read');
    expect(screenSource).toContain('Failed to send file payload.');
    expect(screenSource).toContain("Alert.alert('Transfer failed'");
  });
});

describe('manifest transmission failure restores UI', () => {
  it('restores the pending transfer state and shows an error', () => {
    expect(screenSource).toContain('Failed to send file manifest.');
    expect(screenSource).toContain('status: \'pending\'');
    expect(screenSource).toMatch(/finally \{\s*isSendingRef\.current = false;\s*setIsSending\(false\);/);
  });
});

describe('duplicate send prevention', () => {
  it('guards sendMessage with a synchronous ref and logs duplicate presses', () => {
    expect(screenSource).toContain('isSendingRef');
    expect(screenSource).toContain('duplicate: true');
    expect(screenSource).toMatch(/if \(isSendingRef\.current\) \{\s*logStage\('SEND_BUTTON_PRESSED'/);
  });
});

describe('diagnostic logging stages', () => {
  it('records every required stage', () => {
    const stages = [
      'SEND_BUTTON_PRESSED',
      'ATTACHMENT_DETECTED',
      'ATTACHMENT_VALIDATED',
      'LOCAL_FILE_EXISTS',
      'SHA256_VALIDATED',
      'MANIFEST_GENERATED',
      'MANIFEST_PERSISTED',
      'MANIFEST_SEND_STARTED',
      'MANIFEST_SEND_SUCCESS',
      'FILE_READY_RECEIVED',
      'FILE_TRANSFER_STARTED',
      'FILE_TRANSFER_PROGRESS',
      'FILE_TRANSFER_COMPLETED',
      'FILE_TRANSFER_FAILED',
    ];
    const combined = screenSource + fs.readFileSync(
      path.join(root, 'src/messaging/attachmentFlow.ts'),
      'utf8'
    );
    for (const stage of stages) {
      expect(combined).toContain(stage);
    }
  });

  it('does not log raw message contents from the transport bridge', () => {
    expect(bridgeSource).not.toContain("console.log('[MeshTransportEvent] received:', JSON.stringify(event))");
  });
});

describe('native bridge wiring', () => {
  it('registers sendFile, computeFileSha256 and prepareIncomingTransfer in Kotlin', () => {
    expect(kotlinSource).toMatch(/fun sendFile\(endpointId: String, localFilePath: String, transferId: String, promise: Promise\)/);
    expect(kotlinSource).toMatch(/fun computeFileSha256\(filePath: String, promise: Promise\)/);
    expect(kotlinSource).toMatch(/fun prepareIncomingTransfer\(endpointId: String, transferId: String, promise: Promise\)/);
  });

  it('JS bridge calls sendFile with endpoint, path and transfer id in order', () => {
    expect(bridgeSource).toMatch(/MeshTransportNative\.sendFile\(\s*options\.endpoint_id,\s*toNativeFilePath\(options\.local_file_path\),\s*options\.transfer_id\s*\)/);
  });

  it('Kotlin resolves file:// URIs before opening the file', () => {
    expect(kotlinSource).toContain('resolveLocalFile(localFilePath)');
    expect(kotlinSource).toContain('Uri.parse(pathOrUri).path');
    expect(kotlinSource).toContain('resolveLocalFile(filePath)');
  });

  it('Kotlin resolves the sendFile promise only after transport acceptance', () => {
    const sendFileStart = kotlinSource.indexOf('fun sendFile(');
    const sendFileEnd = kotlinSource.indexOf('fun prepareIncomingTransfer(');
    const sendFileBody = kotlinSource.slice(sendFileStart, sendFileEnd);
    expect(sendFileBody).not.toMatch(/\.addOnFailureListener[\s\S]*promise\.resolve\(true\)\s*\n\s*\}\s*\n\s*\}\s*\n\s*catch/);
    expect(sendFileBody).toContain('promise.resolve(true)');
    expect(sendFileBody).toContain('promise.reject("SEND_FILE_ERROR"');
  });

  it('Kotlin attributes outgoing and incoming progress by transfer id', () => {
    expect(kotlinSource).toContain('outgoingPayloadTransfers');
    expect(kotlinSource).toContain('incomingTransferIds');
    expect(kotlinSource).toContain('pendingIncomingTransfers.remove(endpointId)');
  });
});
