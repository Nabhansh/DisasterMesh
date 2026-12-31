/**
 * DisasterMesh — attachment transfer protocol and send-button helpers.
 *
 * Pure, testable logic for the file attachment flow: send button state,
 * manifest / FILE_READY / FILE_RECEIVED_VERIFIED envelopes, checksum
 * validation, path normalization, and calling native sendFile().
 * Free of native imports so it can be unit tested under Jest.
 */

import type { MessageEnvelope } from '../types';
import type { FileTransferManifest, SendFileOptions } from '../transport/types';
import { parseFileTransferManifest } from './helpers';

export type TransferControlType = 'file_ready' | 'file_received_verified';

export interface TransferControlMessage {
  type: TransferControlType;
  transfer_id: string;
  attachment_id?: string;
  sha256?: string;
}

/** Transfer statuses from which a new send attempt is allowed. */
export const SENDABLE_TRANSFER_STATUSES: readonly string[] = ['pending', 'failed', 'cancelled'];

/** True when the transfer is active and must block another send. */
export function isTransferActive(status?: string | null): boolean {
  if (!status) return false;
  return !SENDABLE_TRANSFER_STATUSES.includes(status);
}

/** A valid SHA-256 is exactly 64 hexadecimal characters. */
export function isValidSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value);
}

/**
 * Convert a file:// URI to a filesystem path for the Android native bridge.
 * Plain paths are returned unchanged.
 */
export function localPathFromUri(pathOrUri: string): string {
  if (typeof pathOrUri !== 'string') return '';
  if (!pathOrUri.startsWith('file://')) return pathOrUri;
  const stripped = pathOrUri.slice('file://'.length);
  try {
    return decodeURIComponent(stripped);
  } catch {
    return stripped;
  }
}

/**
 * Convert a plain filesystem path to a file:// URI for expo-file-system.
 * Existing file:// URIs are returned unchanged.
 */
export function localUriFromPath(pathOrUri: string): string {
  if (typeof pathOrUri !== 'string' || pathOrUri.length === 0) return pathOrUri;
  if (pathOrUri.startsWith('file://')) return pathOrUri;
  return `file://${pathOrUri.startsWith('/') ? '' : '/'}${pathOrUri}`;
}

export interface SendButtonParams {
  isSending: boolean;
  destinationId?: string | null;
  destinationConnected: boolean | null;
  hasAttachment: boolean;
  input: string;
  transferStatus?: string | null;
}

/**
 * Send button disabled state.
 * A selected attachment is always sendable with an empty text input.
 * Destination and connection problems are reported by sendMessage() as
 * visible alerts, so they do not silently disable the button.
 */
export function computeSendButtonDisabled(params: SendButtonParams): boolean {
  if (params.isSending) return true;
  if (params.hasAttachment) {
    return isTransferActive(params.transferStatus);
  }
  return params.input.trim().length === 0;
}

/** Build the chat envelope that carries a file manifest in payload.manifest. */
export function buildFileManifestEnvelope(params: {
  manifest: FileTransferManifest;
  messageId: string;
  senderId: string;
  destinationId: string;
}): MessageEnvelope {
  return {
    message_id: params.messageId,
    sender_id: params.senderId,
    destination_id: params.destinationId,
    message_type: 'chat_message',
    timestamp: params.manifest.timestamp,
    ttl: 8,
    hop_count: 0,
    payload: {
      text: '',
      type: 'file_manifest',
      manifest: params.manifest,
    },
    protocol_version: '1.0.0',
  };
}

/** Extract and parse a manifest from a payload.manifest envelope. */
export function extractManifest(envelope: MessageEnvelope | null): FileTransferManifest | null {
  if (!envelope || envelope.message_type !== 'chat_message') return null;
  const payload = envelope.payload as Record<string, unknown> | undefined;
  if (!payload || payload.type !== 'file_manifest' || payload.manifest == null) return null;
  try {
    return parseFileTransferManifest(JSON.stringify(payload.manifest));
  } catch {
    return null;
  }
}

/** Build the receiver's FILE_READY acknowledgement envelope. */
export function buildFileReadyEnvelope(params: {
  transferId: string;
  messageId: string;
  senderId: string;
  destinationId: string;
  timestamp?: string;
}): MessageEnvelope {
  return {
    message_id: params.messageId,
    sender_id: params.senderId,
    destination_id: params.destinationId,
    message_type: 'chat_message',
    timestamp: params.timestamp ?? new Date().toISOString(),
    ttl: 8,
    hop_count: 0,
    payload: {
      type: 'file_ready',
      transfer_id: params.transferId,
    },
    protocol_version: '1.0.0',
  };
}

/** Build the receiver's FILE_RECEIVED_VERIFIED acknowledgement envelope. */
export function buildFileReceivedVerifiedEnvelope(params: {
  transferId: string;
  attachmentId: string;
  sha256: string;
  messageId: string;
  senderId: string;
  destinationId: string;
  timestamp?: string;
}): MessageEnvelope {
  return {
    message_id: params.messageId,
    sender_id: params.senderId,
    destination_id: params.destinationId,
    message_type: 'chat_message',
    timestamp: params.timestamp ?? new Date().toISOString(),
    ttl: 8,
    hop_count: 0,
    payload: {
      type: 'file_received_verified',
      transfer_id: params.transferId,
      attachment_id: params.attachmentId,
      sha256: params.sha256,
    },
    protocol_version: '1.0.0',
  };
}

/**
 * Parse a transfer control message (FILE_READY or FILE_RECEIVED_VERIFIED).
 * Accepts the enveloped form and also the legacy raw JSON form
 * `{ type, transfer_id }` so older peers still work.
 */
export function parseTransferControl(
  raw: string,
  envelope: MessageEnvelope | null
): TransferControlMessage | null {
  const fromObject = (obj: any): TransferControlMessage | null => {
    if (!obj || typeof obj !== 'object') return null;
    if (obj.type !== 'file_ready' && obj.type !== 'file_received_verified') return null;
    if (typeof obj.transfer_id !== 'string' || obj.transfer_id.length === 0) return null;
    return {
      type: obj.type,
      transfer_id: obj.transfer_id,
      attachment_id: typeof obj.attachment_id === 'string' ? obj.attachment_id : undefined,
      sha256: typeof obj.sha256 === 'string' ? obj.sha256 : undefined,
    };
  };

  if (envelope && envelope.message_type === 'chat_message') {
    const parsed = fromObject(envelope.payload);
    if (parsed) return parsed;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      return fromObject(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return null;
}

export interface PendingOutgoingTransfer {
  transferId: string;
  endpointId?: string;
  localPath?: string;
  status?: string;
}

export interface FileReadyOutcome {
  ok: boolean;
  error?: string;
  duplicate?: boolean;
}

/**
 * Handle a FILE_READY acknowledgement from the receiver.
 * Matches the pending outgoing transfer and calls native sendFile()
 * with the correct endpoint, local path and transfer id.
 */
export async function sendFileOnFileReady(params: {
  transferId: string;
  endpointId: string;
  pending: PendingOutgoingTransfer | null;
  sendFile: (options: SendFileOptions) => Promise<void>;
  onStage?: (stage: string, meta: Record<string, unknown>) => void;
}): Promise<FileReadyOutcome> {
  const { transferId, endpointId, pending, sendFile, onStage } = params;

  if (!pending || pending.transferId !== transferId) {
    return { ok: false, error: 'No pending transfer for FILE_READY acknowledgement.' };
  }
  if (pending.endpointId && pending.endpointId !== endpointId) {
    return { ok: false, error: 'FILE_READY came from a different device.' };
  }
  if (pending.status === 'file_sent' || pending.status === 'completed') {
    return { ok: true, duplicate: true };
  }
  if (pending.status && pending.status !== 'manifest_sent' && pending.status !== 'pending') {
    return { ok: false, error: 'Transfer is not waiting for FILE_READY.' };
  }
  if (!pending.localPath) {
    return { ok: false, error: 'Pending transfer has no local file path.' };
  }

  onStage?.('FILE_TRANSFER_STARTED', { transfer_id: transferId, endpoint_id: endpointId });
  try {
    await sendFile({
      endpoint_id: endpointId,
      local_file_path: localPathFromUri(pending.localPath),
      transfer_id: transferId,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || 'Failed to send file payload.' };
  }
}
