/**
 * DisasterMesh — incoming file receiver processing (production logic).
 *
 * This module is the receiver state machine used by MessagingScreen. It is
 * free of React Native / native imports and receives its platform
 * dependencies (SQLite store, native prepare/send bridge, local file probe)
 * through IncomingReceiverDeps. Under Jest the same functions run against a
 * real SQLite database and real files on disk; on Android they run against
 * expo-sqlite, the Kotlin MeshTransport module and expo-file-system.
 *
 * Protocol (unchanged):
 *   manifest envelope (payload.manifest)
 *     -> validate + deduplicate + persist pending attachment
 *     -> prepareIncomingTransfer(endpoint, transfer_id)
 *     -> FILE_READY envelope
 *   incoming FILE payload completes
 *     -> verify actual local file size and SHA-256 against the manifest
 *     -> persist completed attachment
 *     -> FILE_RECEIVED_VERIFIED envelope (only after verification)
 */

import type { AttachmentMetadata } from '../types';
import type { FileTransferManifest } from '../transport/types';
import { sanitizeFilename, validateFileTransferManifest } from './helpers';
import {
  buildFileReadyEnvelope,
  buildFileReceivedVerifiedEnvelope,
  isValidSha256,
} from './attachmentFlow';
import { generateMessageId } from '../utils/ids';

export interface ReceiverFileProbe {
  exists: boolean;
  size: number;
  sha256: string;
}

export interface ReceiverStore {
  initDb(): Promise<unknown>;
  upsertAttachment(attachment: AttachmentMetadata): Promise<void>;
  getAttachment(attachment_id: string): Promise<AttachmentMetadata | null>;
  getAttachmentByTransferId(transfer_id: string): Promise<AttachmentMetadata | null>;
  listIncomingAttachmentsByStatus(
    status: AttachmentMetadata['transfer_status']
  ): Promise<AttachmentMetadata[]>;
  updateAttachmentStatus(
    attachment_id: string,
    status: AttachmentMetadata['transfer_status']
  ): Promise<boolean>;
}

export interface IncomingReceiverDeps {
  store: ReceiverStore;
  prepareIncomingTransfer(endpointId: string, transferId: string): Promise<void>;
  sendMessage(options: { endpoint_id: string; message: string }): Promise<void>;
  /** Probe the actual file on disk. Must return real size and real SHA-256. */
  inspectLocalFile(localPath: string): Promise<ReceiverFileProbe>;
  getLocalDeviceId: () => string;
  onStage?: (stage: string, meta: Record<string, unknown>) => void;
  now?: () => string;
  newMessageId?: () => string;
}

export interface PendingIncomingTransfer {
  transferId: string;
  attachmentId: string;
  endpointId: string;
  messageId: string;
  filename: string;
  fileSize: number;
  sha256: string;
  mediaType: 'photo' | 'video';
  mimeType: string;
}

export interface ReceiverOutcome {
  ok: boolean;
  reason?: string;
  error?: string;
  duplicate?: boolean;
  pending?: PendingIncomingTransfer;
  attachment?: AttachmentMetadata;
}

export interface RecoveryOutcome {
  recovered: number;
  attachmentIds: string[];
}

function stage(deps: IncomingReceiverDeps, name: string, meta: Record<string, unknown>): void {
  deps.onStage?.(name, meta);
}

function nowIso(deps: IncomingReceiverDeps): string {
  return (deps.now ?? (() => new Date().toISOString()))();
}

function newMessageId(deps: IncomingReceiverDeps): string {
  return (deps.newMessageId ?? generateMessageId)();
}

/**
 * Receiver step 1: validate an incoming manifest, reject duplicates or
 * mismatched transfer/attachment IDs, persist the pending attachment, prime
 * the native incoming transfer association, then acknowledge with FILE_READY.
 */
export async function handleIncomingManifest(
  manifest: FileTransferManifest,
  endpointId: string,
  deps: IncomingReceiverDeps
): Promise<ReceiverOutcome> {
  stage(deps, 'MANIFEST_RECEIVED', {
    transfer_id: manifest?.transfer_id,
    attachment_id: manifest?.attachment_id,
    endpoint_id: endpointId,
  });

  const validation = validateFileTransferManifest(manifest);
  if (!validation.valid) {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: manifest?.transfer_id,
      attachment_id: manifest?.attachment_id,
      endpoint_id: endpointId,
      reason: 'invalid_manifest',
    });
    return {
      ok: false,
      reason: 'invalid_manifest',
      error: validation.errors.join('; ') || 'Received an invalid file manifest.',
    };
  }

  try {
    await deps.store.initDb();
  } catch (e) {
    return {
      ok: false,
      reason: 'storage_unavailable',
      error: (e as Error)?.message || 'Failed to open local storage.',
    };
  }

  let existingByTransfer: AttachmentMetadata | null = null;
  let existingByAttachment: AttachmentMetadata | null = null;
  try {
    existingByTransfer = await deps.store.getAttachmentByTransferId(manifest.transfer_id);
    existingByAttachment = await deps.store.getAttachment(manifest.attachment_id);
  } catch (e) {
    return {
      ok: false,
      reason: 'storage_error',
      error: (e as Error)?.message || 'Failed to read existing attachment records.',
    };
  }

  // Transfer ID and attachment ID must correlate one-to-one.
  if (existingByTransfer && existingByTransfer.attachment_id !== manifest.attachment_id) {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: manifest.transfer_id,
      attachment_id: manifest.attachment_id,
      endpoint_id: endpointId,
      reason: 'attachment_id_mismatch',
    });
    return {
      ok: false,
      reason: 'attachment_id_mismatch',
      error: 'Manifest attachment ID does not match the existing transfer ID.',
    };
  }
  if (existingByAttachment && existingByAttachment.transfer_id !== manifest.transfer_id) {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: manifest.transfer_id,
      attachment_id: manifest.attachment_id,
      endpoint_id: endpointId,
      reason: 'transfer_id_mismatch',
    });
    return {
      ok: false,
      reason: 'transfer_id_mismatch',
      error: 'Manifest transfer ID does not match the existing attachment ID.',
    };
  }

  if (existingByTransfer) {
    const status = existingByTransfer.transfer_status;
    if (status === 'pending' || status === 'completed') {
      stage(deps, 'MANIFEST_DUPLICATE_REJECTED', {
        transfer_id: manifest.transfer_id,
        attachment_id: manifest.attachment_id,
        endpoint_id: endpointId,
        status,
      });
      return {
        ok: false,
        duplicate: true,
        reason: 'duplicate_transfer',
        error: 'Duplicate file manifest rejected.',
      };
    }
    // failed / cancelled: allow the sender to retry with the same IDs.
  }

  const displayFilename = sanitizeFilename(manifest.filename);
  const mediaType: 'photo' | 'video' = manifest.mime_type.startsWith('image/') ? 'photo' : 'video';
  const pendingAttachment: AttachmentMetadata = {
    attachment_id: manifest.attachment_id,
    message_id: manifest.message_id,
    transfer_id: manifest.transfer_id,
    media_type: mediaType,
    mime_type: manifest.mime_type,
    filename: displayFilename,
    file_size: manifest.file_size,
    sha256: manifest.sha256,
    timestamp: manifest.timestamp,
    transfer_status: 'pending',
    local_path: '',
    endpoint_id: endpointId,
    direction: 'incoming',
  };

  try {
    await deps.store.upsertAttachment(pendingAttachment);
  } catch (e) {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: manifest.transfer_id,
      attachment_id: manifest.attachment_id,
      endpoint_id: endpointId,
      reason: 'manifest_persist_failed',
    });
    return {
      ok: false,
      reason: 'manifest_persist_failed',
      error: 'Failed to persist the incoming file manifest.',
    };
  }
  stage(deps, 'MANIFEST_PERSISTED', {
    transfer_id: manifest.transfer_id,
    attachment_id: manifest.attachment_id,
    endpoint_id: endpointId,
  });

  // Link the next incoming FILE payload from this endpoint to this transfer id.
  try {
    await deps.prepareIncomingTransfer(endpointId, manifest.transfer_id);
  } catch (e) {
    await deps.store
      .updateAttachmentStatus(manifest.attachment_id, 'failed')
      .catch(() => false);
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: manifest.transfer_id,
      attachment_id: manifest.attachment_id,
      endpoint_id: endpointId,
      reason: 'prepare_incoming_failed',
    });
    return {
      ok: false,
      reason: 'prepare_incoming_failed',
      error: 'Failed to prepare the incoming file transfer.',
    };
  }

  const readyEnvelope = buildFileReadyEnvelope({
    transferId: manifest.transfer_id,
    messageId: newMessageId(deps),
    senderId: deps.getLocalDeviceId() || 'local-device',
    destinationId: endpointId,
  });
  try {
    await deps.sendMessage({
      endpoint_id: endpointId,
      message: JSON.stringify(readyEnvelope),
    });
  } catch (e) {
    await deps.store
      .updateAttachmentStatus(manifest.attachment_id, 'failed')
      .catch(() => false);
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: manifest.transfer_id,
      attachment_id: manifest.attachment_id,
      endpoint_id: endpointId,
      reason: 'file_ready_send_failed',
    });
    return {
      ok: false,
      reason: 'file_ready_send_failed',
      error: 'Failed to send FILE_READY acknowledgement.',
    };
  }
  stage(deps, 'FILE_READY_SENT', {
    transfer_id: manifest.transfer_id,
    attachment_id: manifest.attachment_id,
    endpoint_id: endpointId,
  });

  return {
    ok: true,
    pending: {
      transferId: manifest.transfer_id,
      attachmentId: manifest.attachment_id,
      endpointId,
      messageId: manifest.message_id,
      filename: manifest.filename,
      fileSize: manifest.file_size,
      sha256: manifest.sha256,
      mediaType,
      mimeType: manifest.mime_type,
    },
  };
}

/**
 * Receiver step 2: an incoming FILE payload completed. Verify the actual file
 * on disk (existence, size, SHA-256) against the persisted manifest. Only a
 * verified file is persisted as completed and acknowledged with
 * FILE_RECEIVED_VERIFIED.
 */
export async function handleIncomingFileCompleted(
  params: {
    transferId: string;
    endpointId: string;
    localPath: string;
  },
  deps: IncomingReceiverDeps
): Promise<ReceiverOutcome> {
  const { transferId, endpointId, localPath } = params;
  stage(deps, 'FILE_TRANSFER_COMPLETED', {
    transfer_id: transferId,
    endpoint_id: endpointId,
    direction: 'incoming',
  });

  if (typeof transferId !== 'string' || transferId.length === 0) {
    return { ok: false, reason: 'unknown_transfer', error: 'Incoming completion has no transfer ID.' };
  }

  try {
    await deps.store.initDb();
  } catch (e) {
    return {
      ok: false,
      reason: 'storage_unavailable',
      error: (e as Error)?.message || 'Failed to open local storage.',
    };
  }

  let attachment: AttachmentMetadata | null = null;
  try {
    attachment = await deps.store.getAttachmentByTransferId(transferId);
  } catch (e) {
    return {
      ok: false,
      reason: 'storage_error',
      error: (e as Error)?.message || 'Failed to read the pending attachment.',
    };
  }

  if (!attachment) {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: transferId,
      endpoint_id: endpointId,
      reason: 'unknown_transfer',
    });
    return { ok: false, reason: 'unknown_transfer', error: 'No pending incoming transfer for this transfer ID.' };
  }
  if (attachment.direction !== 'incoming') {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: transferId,
      attachment_id: attachment.attachment_id,
      endpoint_id: endpointId,
      reason: 'not_incoming',
    });
    return { ok: false, reason: 'not_incoming', error: 'Transfer is not an incoming transfer.' };
  }
  if (attachment.endpoint_id && attachment.endpoint_id !== endpointId) {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: transferId,
      attachment_id: attachment.attachment_id,
      endpoint_id: endpointId,
      reason: 'endpoint_mismatch',
    });
    return { ok: false, reason: 'endpoint_mismatch', error: 'Incoming file came from a different device.' };
  }
  if (attachment.transfer_status === 'completed') {
    return { ok: true, duplicate: true, attachment };
  }
  if (attachment.transfer_status !== 'pending') {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: transferId,
      attachment_id: attachment.attachment_id,
      endpoint_id: endpointId,
      reason: 'invalid_state',
    });
    return { ok: false, reason: 'invalid_state', error: 'Transfer is not pending.' };
  }

  const failVerification = async (
    reason: string,
    error: string
  ): Promise<ReceiverOutcome> => {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: transferId,
      attachment_id: attachment!.attachment_id,
      endpoint_id: endpointId,
      reason,
    });
    await deps.store
      .updateAttachmentStatus(attachment!.attachment_id, 'failed')
      .catch(() => false);
    return { ok: false, reason, error };
  };

  if (typeof localPath !== 'string' || localPath.length === 0) {
    return failVerification('missing_local_file', 'Received file path is missing.');
  }

  let probe: ReceiverFileProbe;
  try {
    probe = await deps.inspectLocalFile(localPath);
  } catch {
    probe = { exists: false, size: 0, sha256: '' };
  }
  if (!probe || !probe.exists) {
    return failVerification('file_missing', 'Received file was not found on this device.');
  }

  // Actual file-size verification against the manifest.
  const actualSize = Number(probe.size || 0);
  if (actualSize !== attachment.file_size) {
    return failVerification(
      'size_mismatch',
      `File verification failed. Size mismatch: expected ${attachment.file_size}, got ${actualSize}.`
    );
  }
  if (actualSize <= 0) {
    return failVerification('file_empty', 'Received file is empty or incomplete.');
  }
  stage(deps, 'FILE_SIZE_VERIFIED', {
    transfer_id: transferId,
    attachment_id: attachment.attachment_id,
    endpoint_id: endpointId,
    file_size: actualSize,
  });

  // SHA-256 verification against the manifest using the actual file on disk.
  const actualSha = typeof probe.sha256 === 'string' ? probe.sha256 : '';
  const expectedSha = attachment.sha256 || '';
  if (
    !isValidSha256(actualSha) ||
    !isValidSha256(expectedSha) ||
    actualSha.toLowerCase() !== expectedSha.toLowerCase()
  ) {
    return failVerification(
      'sha256_mismatch',
      'File verification failed. SHA-256 mismatch.'
    );
  }
  stage(deps, 'SHA256_VERIFIED', {
    transfer_id: transferId,
    attachment_id: attachment.attachment_id,
    endpoint_id: endpointId,
  });

  // Persist the verified attachment.
  const verifiedAttachment: AttachmentMetadata = {
    attachment_id: attachment.attachment_id,
    message_id: attachment.message_id || '',
    transfer_id: attachment.transfer_id,
    media_type: attachment.media_type,
    mime_type: attachment.mime_type || 'application/octet-stream',
    filename: attachment.filename || 'file',
    file_size: actualSize,
    sha256: actualSha,
    timestamp: nowIso(deps),
    transfer_status: 'completed',
    local_path: localPath,
    endpoint_id: attachment.endpoint_id || endpointId,
    direction: 'incoming',
  };
  try {
    await deps.store.upsertAttachment(verifiedAttachment);
  } catch (e) {
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: transferId,
      attachment_id: attachment.attachment_id,
      endpoint_id: endpointId,
      reason: 'attachment_persist_failed',
    });
    return {
      ok: false,
      reason: 'attachment_persist_failed',
      error: 'Failed to persist the received attachment.',
    };
  }
  stage(deps, 'ATTACHMENT_PERSISTED', {
    transfer_id: transferId,
    attachment_id: attachment.attachment_id,
    endpoint_id: endpointId,
  });

  // Only now, after verification and persistence, generate FILE_RECEIVED_VERIFIED.
  const verifiedEnvelope = buildFileReceivedVerifiedEnvelope({
    transferId: verifiedAttachment.transfer_id,
    attachmentId: verifiedAttachment.attachment_id,
    sha256: actualSha,
    messageId: newMessageId(deps),
    senderId: deps.getLocalDeviceId() || 'local-device',
    destinationId: endpointId,
  });
  try {
    await deps.sendMessage({
      endpoint_id: endpointId,
      message: JSON.stringify(verifiedEnvelope),
    });
  } catch (e) {
    await deps.store
      .updateAttachmentStatus(verifiedAttachment.attachment_id, 'failed')
      .catch(() => false);
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: transferId,
      attachment_id: verifiedAttachment.attachment_id,
      endpoint_id: endpointId,
      reason: 'verified_ack_send_failed',
    });
    return {
      ok: false,
      reason: 'verified_ack_send_failed',
      error: 'Failed to send verification acknowledgement.',
    };
  }
  stage(deps, 'FILE_RECEIVED_VERIFIED_SENT', {
    transfer_id: transferId,
    attachment_id: verifiedAttachment.attachment_id,
    endpoint_id: endpointId,
  });

  return { ok: true, attachment: verifiedAttachment };
}

/**
 * Receiver step 2 (failure path): the incoming transfer failed or was
 * cancelled. Mark a pending incoming attachment as failed/cancelled so a
 * retried manifest with the same IDs is accepted later.
 */
export async function handleIncomingTransferEnded(
  params: {
    transferId: string;
    endpointId?: string;
    status: 'failed' | 'cancelled';
    error?: string;
  },
  deps: IncomingReceiverDeps
): Promise<ReceiverOutcome> {
  const { transferId, endpointId } = params;
  if (typeof transferId !== 'string' || transferId.length === 0) {
    return { ok: false, reason: 'unknown_transfer' };
  }
  try {
    await deps.store.initDb();
    const attachment = await deps.store.getAttachmentByTransferId(transferId);
    if (!attachment || attachment.direction !== 'incoming') {
      return { ok: false, reason: 'unknown_transfer' };
    }
    if (attachment.transfer_status === 'pending') {
      await deps.store.updateAttachmentStatus(attachment.attachment_id, params.status);
    }
    stage(deps, 'FILE_TRANSFER_FAILED', {
      transfer_id: transferId,
      attachment_id: attachment.attachment_id,
      endpoint_id: endpointId,
      status: params.status,
      error: params.error,
      direction: 'incoming',
    });
    return { ok: true, attachment };
  } catch (e) {
    return {
      ok: false,
      reason: 'storage_error',
      error: (e as Error)?.message || 'Failed to update incoming transfer state.',
    };
  }
}

/**
 * Restart recovery: a pending incoming attachment that was interrupted by an
 * app restart can no longer complete (the native transfer association is
 * gone). Mark it failed so the sender can retry with the same IDs.
 */
export async function recoverPendingIncomingTransfers(
  deps: IncomingReceiverDeps
): Promise<RecoveryOutcome> {
  try {
    await deps.store.initDb();
    const pending = await deps.store.listIncomingAttachmentsByStatus('pending');
    const attachmentIds: string[] = [];
    for (const attachment of pending) {
      await deps.store.updateAttachmentStatus(attachment.attachment_id, 'failed');
      attachmentIds.push(attachment.attachment_id);
      stage(deps, 'FILE_TRANSFER_FAILED', {
        transfer_id: attachment.transfer_id,
        attachment_id: attachment.attachment_id,
        endpoint_id: attachment.endpoint_id,
        reason: 'interrupted_by_restart',
        direction: 'incoming',
      });
    }
    return { recovered: attachmentIds.length, attachmentIds };
  } catch {
    return { recovered: 0, attachmentIds: [] };
  }
}
