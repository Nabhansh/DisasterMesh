/**
 * DisasterMesh — single-device receiver-side test harness.
 *
 * Scope: SIMULATED incoming transfer on one machine (no second phone, no
 * Nearby endpoint, no network). These tests drive the production receiver
 * logic in src/messaging/receiverFlow.ts — the same functions MessagingScreen
 * calls — against:
 *   - a real SQLite database (production schema and persistence SQL via
 *     Node's SQLite engine in __mocks__/expo-sqlite.js),
 *   - a real locally generated PNG image on disk,
 *   - real file-size and real streaming SHA-256 checks.
 *
 * Simulated step only: placing the received file into the app storage folder
 * stands in for the Kotlin Nearby FILE payload copy. That native copy and the
 * Nearby transport itself are NOT exercised here; they need a physical test.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import {
  handleIncomingManifest,
  handleIncomingFileCompleted,
  handleIncomingTransferEnded,
  recoverPendingIncomingTransfers,
  type IncomingReceiverDeps,
  type ReceiverFileProbe,
  type ReceiverOutcome,
} from '../messaging/receiverFlow';
import {
  initDb,
  closeDb,
  getAttachment,
  getAttachmentByTransferId,
  upsertAttachment,
  updateAttachmentStatus,
  listIncomingAttachmentsByStatus,
} from '../persistence';
import {
  parseIncomingEnvelope,
  generateManifest,
  calculateFileSha256,
  validateFileTransferManifest,
} from '../messaging/helpers';
import {
  buildFileManifestEnvelope,
  extractManifest,
  parseTransferControl,
  localUriFromPath,
} from '../messaging/attachmentFlow';
import type { FileTransferManifest } from '../transport/types';

const ENDPOINT_ID = 'OPPO-RECEIVER-ENDPOINT';
const LOCAL_DEVICE_ID = 'device-oppo-local';
const PEER_DEVICE_ID = 'device-sender-remote';

// ------------------------------------------------------------------ //
// Locally generated test image (valid PNG, no external asset/network)
// ------------------------------------------------------------------ //

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function generateTestPng(width = 48, height = 32): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc(height * (1 + width * 3));
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0; // filter byte
    for (let x = 0; x < width; x++) {
      raw[o++] = (x * 5 + y * 3) & 0xff;
      raw[o++] = (x * 7 + y) & 0xff;
      raw[o++] = (y * 11 + x) & 0xff;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------ //
// Real file probe (real size, real streaming SHA-256)
// ------------------------------------------------------------------ //

async function nodeInspectLocalFile(localPath: string): Promise<ReceiverFileProbe> {
  try {
    const stat = fs.statSync(localPath);
    if (!stat.isFile()) return { exists: false, size: 0, sha256: '' };
    const sha256 = await calculateFileSha256(localPath);
    return { exists: true, size: stat.size, sha256 };
  } catch {
    return { exists: false, size: 0, sha256: '' };
  }
}

// ------------------------------------------------------------------ //
// Harness setup
// ------------------------------------------------------------------ //

interface SentMessage {
  endpoint_id: string;
  message: string;
}

interface Harness {
  deps: IncomingReceiverDeps;
  sent: SentMessage[];
  prepared: Array<{ endpointId: string; transferId: string }>;
  stages: Array<{ stage: string; meta: Record<string, unknown> }>;
  control: {
    failSend: boolean;
    failPrepare: boolean;
    localDeviceId: string;
  };
}

let tmpDir: string;
let dbDir: string;
let appAttachmentsDir: string;
let senderDir: string;

function createHarness(): Harness {
  const sent: SentMessage[] = [];
  const prepared: Array<{ endpointId: string; transferId: string }> = [];
  const stages: Array<{ stage: string; meta: Record<string, unknown> }> = [];
  const control = {
    failSend: false,
    failPrepare: false,
    localDeviceId: LOCAL_DEVICE_ID,
  };
  const deps: IncomingReceiverDeps = {
    store: {
      initDb,
      upsertAttachment,
      getAttachment,
      getAttachmentByTransferId,
      listIncomingAttachmentsByStatus,
      updateAttachmentStatus,
    },
    prepareIncomingTransfer: async (endpointId, transferId) => {
      if (control.failPrepare) throw new Error('prepare failed');
      prepared.push({ endpointId, transferId });
    },
    sendMessage: async (options) => {
      if (control.failSend) throw new Error('send failed');
      sent.push(options);
    },
    inspectLocalFile: nodeInspectLocalFile,
    getLocalDeviceId: () => control.localDeviceId,
    onStage: (stage, meta) => stages.push({ stage, meta }),
  };
  return { deps, sent, prepared, stages, control };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-receiver-test-'));
  dbDir = path.join(tmpDir, 'db');
  appAttachmentsDir = path.join(tmpDir, 'app-files', 'attachments');
  senderDir = path.join(tmpDir, 'sender');
  fs.mkdirSync(appAttachmentsDir, { recursive: true });
  fs.mkdirSync(senderDir, { recursive: true });
  process.env.DM_TEST_SQLITE_DIR = dbDir;
});

afterEach(async () => {
  await closeDb();
  delete process.env.DM_TEST_SQLITE_DIR;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ------------------------------------------------------------------ //
// Production-protocol helpers (manifest generation + receiver pipeline)
// ------------------------------------------------------------------ //

async function makeSourceImage(name = 'photo.png'): Promise<{
  sourcePath: string;
  bytes: Buffer;
  size: number;
  sha256: string;
}> {
  const bytes = generateTestPng();
  const sourcePath = path.join(senderDir, name);
  fs.writeFileSync(sourcePath, bytes);
  const sha256 = await calculateFileSha256(sourcePath);
  return { sourcePath, bytes, size: bytes.length, sha256 };
}

async function buildManifestFor(
  image: { size: number; sha256: string },
  opts: { transferId?: string; attachmentId?: string; messageId?: string; filename?: string } = {}
): Promise<FileTransferManifest> {
  return generateManifest({
    attachment_id: opts.attachmentId ?? 'att-receiver-1',
    message_id: opts.messageId ?? 'dm-msg-receiver-1',
    transfer_id: opts.transferId ?? 'transfer-receiver-1',
    media_type: 'photo',
    mime_type: 'image/png',
    filename: opts.filename ?? 'photo.png',
    file_size: image.size,
    sha256: image.sha256,
    timestamp: '2026-12-31T12:00:00.000Z',
    sender_id: PEER_DEVICE_ID,
  });
}

/** Drive the production incoming path: envelope JSON -> parse -> extract -> receiver. */
async function deliverManifestEnvelope(
  manifest: FileTransferManifest,
  harness: Harness
): Promise<{ raw: string; outcome: ReceiverOutcome }> {
  const envelope = buildFileManifestEnvelope({
    manifest,
    messageId: manifest.message_id,
    senderId: PEER_DEVICE_ID,
    destinationId: ENDPOINT_ID,
  });
  const raw = JSON.stringify(envelope);
  const parsed = parseIncomingEnvelope(raw);
  expect(parsed).not.toBeNull();
  const extracted = extractManifest(parsed);
  expect(extracted).toEqual(manifest);
  const outcome = await handleIncomingManifest(extracted as FileTransferManifest, ENDPOINT_ID, harness.deps);
  return { raw, outcome };
}

/** Simulate the native copy of the received file into app-managed storage. */
function placeReceivedFile(sourcePath: string, name = 'received_1.png'): string {
  const destPath = path.join(appAttachmentsDir, name);
  fs.copyFileSync(sourcePath, destPath);
  return destPath;
}

function controlMessages(sent: SentMessage[], type: 'file_ready' | 'file_received_verified') {
  return sent
    .map((s) => {
      const envelope = parseIncomingEnvelope(s.message);
      const control = parseTransferControl(s.message, envelope);
      return control && control.type === type ? { envelope, control, raw: s } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

// ------------------------------------------------------------------ //
// 1. Incoming manifest validation
// ------------------------------------------------------------------ //

describe('incoming manifest validation', () => {
  it('accepts a valid manifest, persists pending state and sends FILE_READY', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);

    const { outcome } = await deliverManifestEnvelope(manifest, harness);

    expect(outcome.ok).toBe(true);
    expect(outcome.pending).toMatchObject({
      transferId: manifest.transfer_id,
      attachmentId: manifest.attachment_id,
      endpointId: ENDPOINT_ID,
      filename: 'photo.png',
      fileSize: image.size,
      sha256: image.sha256,
    });
    expect(harness.prepared).toEqual([
      { endpointId: ENDPOINT_ID, transferId: manifest.transfer_id },
    ]);
    const ready = controlMessages(harness.sent, 'file_ready');
    expect(ready).toHaveLength(1);
    expect(ready[0].control.transfer_id).toBe(manifest.transfer_id);
    expect(ready[0].envelope?.message_type).toBe('chat_message');

    const row = await getAttachment(manifest.attachment_id);
    expect(row).toMatchObject({
      transfer_id: manifest.transfer_id,
      transfer_status: 'pending',
      direction: 'incoming',
      endpoint_id: ENDPOINT_ID,
      local_path: '',
      file_size: image.size,
      sha256: image.sha256,
    });
  });

  it('rejects invalid manifests before persistence or FILE_READY', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const base = await buildManifestFor(image);

    const invalidCases: FileTransferManifest[] = [
      { ...base, protocol_version: '9.9.9' },
      { ...base, transfer_id: '' },
      { ...base, attachment_id: '' },
      { ...base, mime_type: 'application/x-msdownload' },
      { ...base, sha256: 'not-a-sha256' },
      { ...base, file_size: 60 * 1024 * 1024 },
      { ...base, timestamp: '' },
    ];

    for (const bad of invalidCases) {
      expect(validateFileTransferManifest(bad).valid).toBe(false);
      const outcome = await handleIncomingManifest(bad, ENDPOINT_ID, harness.deps);
      expect(outcome.ok).toBe(false);
      expect(outcome.reason).toBe('invalid_manifest');
      expect(outcome.duplicate).toBeUndefined();
    }
    expect(harness.prepared).toHaveLength(0);
    expect(harness.sent).toHaveLength(0);
    await initDb();
    expect(await getAttachment(base.attachment_id)).toBeNull();
  });

  it('marks the pending attachment failed if FILE_READY cannot be sent', async () => {
    const harness = createHarness();
    harness.control.failSend = true;
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);

    const outcome = await handleIncomingManifest(manifest, ENDPOINT_ID, harness.deps);
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('file_ready_send_failed');
    const row = await getAttachment(manifest.attachment_id);
    expect(row?.transfer_status).toBe('failed');
  });
});

// ------------------------------------------------------------------ //
// 2. Transfer ID and attachment ID correlation
// ------------------------------------------------------------------ //

describe('transfer ID and attachment ID correlation', () => {
  it('rejects a manifest that reuses a transfer ID with a different attachment ID', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);

    const mismatch = { ...manifest, attachment_id: 'att-other' };
    const outcome = await handleIncomingManifest(mismatch, ENDPOINT_ID, harness.deps);

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('attachment_id_mismatch');
    expect(controlMessages(harness.sent, 'file_ready')).toHaveLength(1);
    expect(await getAttachment('att-other')).toBeNull();
  });

  it('rejects a manifest that reuses an attachment ID with a different transfer ID', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);

    const mismatch = { ...manifest, transfer_id: 'transfer-other' };
    const outcome = await handleIncomingManifest(mismatch, ENDPOINT_ID, harness.deps);

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('transfer_id_mismatch');
    expect(controlMessages(harness.sent, 'file_ready')).toHaveLength(1);
  });

  it('rejects completion for unknown transfer IDs and wrong endpoints', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);
    const destPath = placeReceivedFile(image.sourcePath);

    const unknown = await handleIncomingFileCompleted(
      { transferId: 'transfer-does-not-exist', endpointId: ENDPOINT_ID, localPath: destPath },
      harness.deps
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.reason).toBe('unknown_transfer');

    const wrongEndpoint = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: 'OTHER-ENDPOINT', localPath: destPath },
      harness.deps
    );
    expect(wrongEndpoint.ok).toBe(false);
    expect(wrongEndpoint.reason).toBe('endpoint_mismatch');

    expect(controlMessages(harness.sent, 'file_received_verified')).toHaveLength(0);
    expect((await getAttachment(manifest.attachment_id))?.transfer_status).toBe('pending');
  });
});

// ------------------------------------------------------------------ //
// 3. Duplicate manifest rejection
// ------------------------------------------------------------------ //

describe('duplicate manifest rejection', () => {
  it('rejects a duplicate manifest while the transfer is pending', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    const first = await deliverManifestEnvelope(manifest, harness);
    expect(first.outcome.ok).toBe(true);

    const { outcome } = await deliverManifestEnvelope(manifest, harness);
    expect(outcome.ok).toBe(false);
    expect(outcome.duplicate).toBe(true);
    expect(outcome.reason).toBe('duplicate_transfer');
    expect(harness.prepared).toHaveLength(1);
    expect(controlMessages(harness.sent, 'file_ready')).toHaveLength(1);
  });

  it('rejects a duplicate manifest after completion, including after an app restart', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);
    const destPath = placeReceivedFile(image.sourcePath);
    const completed = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: destPath },
      harness.deps
    );
    expect(completed.ok).toBe(true);

    const duplicateBeforeRestart = await deliverManifestEnvelope(manifest, harness);
    expect(duplicateBeforeRestart.outcome.ok).toBe(false);
    expect(duplicateBeforeRestart.outcome.duplicate).toBe(true);

    // App restart: close and reopen the SQLite database, fresh harness.
    await closeDb();
    const restarted = createHarness();
    const duplicateAfterRestart = await deliverManifestEnvelope(manifest, restarted);
    expect(duplicateAfterRestart.outcome.ok).toBe(false);
    expect(duplicateAfterRestart.outcome.duplicate).toBe(true);
    expect(restarted.sent).toHaveLength(0);
    expect(controlMessages(harness.sent, 'file_ready')).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ //
// 4-9. Full simulated receive: storage, size, SHA, corruption, ack, retrieval
// ------------------------------------------------------------------ //

describe('incoming file verification, persistence and acknowledgement', () => {
  it('persists the received file in app-managed storage, verifies size and SHA-256, then sends FILE_RECEIVED_VERIFIED', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    expect(image.bytes.length).toBeGreaterThan(100);
    expect(image.bytes.slice(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    const manifest = await buildManifestFor(image);
    const { outcome: manifestOutcome } = await deliverManifestEnvelope(manifest, harness);
    expect(manifestOutcome.ok).toBe(true);

    const destPath = placeReceivedFile(image.sourcePath);
    // Snapshot the DB at the exact moment the verified ack is sent.
    let statusWhenAckSent: string | null = null;
    const originalSend = harness.deps.sendMessage;
    harness.deps.sendMessage = async (options) => {
      const envelope = parseIncomingEnvelope(options.message);
      const control = parseTransferControl(options.message, envelope);
      if (control?.type === 'file_received_verified') {
        const row = await getAttachmentByTransferId(manifest.transfer_id);
        statusWhenAckSent = row?.transfer_status ?? null;
      }
      await originalSend(options);
    };

    const verified = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: destPath },
      harness.deps
    );

    expect(verified.ok).toBe(true);
    expect(verified.attachment).toMatchObject({
      attachment_id: manifest.attachment_id,
      transfer_id: manifest.transfer_id,
      transfer_status: 'completed',
      local_path: destPath,
      file_size: image.size,
      sha256: image.sha256,
      direction: 'incoming',
      endpoint_id: ENDPOINT_ID,
    });

    // 4. File persistence in app-managed storage (path exists and is inside it).
    expect(destPath.startsWith(appAttachmentsDir + path.sep)).toBe(true);
    expect(fs.existsSync(destPath)).toBe(true);
    expect(fs.statSync(destPath).size).toBe(image.size);
    expect(await calculateFileSha256(destPath)).toBe(image.sha256);

    // 8. FILE_RECEIVED_VERIFIED generated only after verification + persistence.
    expect(statusWhenAckSent).toBe('completed');
    const acks = controlMessages(harness.sent, 'file_received_verified');
    expect(acks).toHaveLength(1);
    expect(acks[0].control.transfer_id).toBe(manifest.transfer_id);
    expect(acks[0].control.attachment_id).toBe(manifest.attachment_id);
    expect(acks[0].control.sha256).toBe(manifest.sha256);
    expect(acks[0].envelope).toMatchObject({
      message_type: 'chat_message',
      sender_id: LOCAL_DEVICE_ID,
      destination_id: ENDPOINT_ID,
    });
    expect(acks[0].raw.endpoint_id).toBe(ENDPOINT_ID);

    // 9. Persistence and retrieval of the received attachment.
    const retrieved = await getAttachment(manifest.attachment_id);
    expect(retrieved).toMatchObject({
      attachment_id: manifest.attachment_id,
      transfer_id: manifest.transfer_id,
      message_id: manifest.message_id,
      file_size: image.size,
      sha256: image.sha256,
      local_path: destPath,
      transfer_status: 'completed',
      direction: 'incoming',
      endpoint_id: ENDPOINT_ID,
      filename: 'photo.png',
      mime_type: 'image/png',
      media_type: 'photo',
    });
    const byTransfer = await getAttachmentByTransferId(manifest.transfer_id);
    expect(byTransfer?.attachment_id).toBe(manifest.attachment_id);
    const completedList = await listIncomingAttachmentsByStatus('completed');
    expect(completedList.map((a) => a.attachment_id)).toEqual([manifest.attachment_id]);

    // Survives an app restart (close and reopen the same database).
    await closeDb();
    await initDb();
    const afterRestart = await getAttachment(manifest.attachment_id);
    expect(afterRestart?.transfer_status).toBe('completed');
    expect(afterRestart?.local_path).toBe(destPath);
    expect(fs.existsSync(afterRestart!.local_path)).toBe(true);

    // Duplicate completion event is ignored without re-sending the ack.
    const duplicate = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: destPath },
      harness.deps
    );
    expect(duplicate.ok).toBe(true);
    expect(duplicate.duplicate).toBe(true);
    expect(controlMessages(harness.sent, 'file_received_verified')).toHaveLength(1);

    // Required diagnostic stages recorded for the receiver path.
    const stageNames = harness.stages.map((s) => s.stage);
    expect(stageNames).toEqual(
      expect.arrayContaining([
        'MANIFEST_RECEIVED',
        'MANIFEST_PERSISTED',
        'FILE_READY_SENT',
        'FILE_TRANSFER_COMPLETED',
        'FILE_SIZE_VERIFIED',
        'SHA256_VERIFIED',
        'ATTACHMENT_PERSISTED',
        'FILE_RECEIVED_VERIFIED_SENT',
      ])
    );
    // Logs contain IDs only, never file contents or personal data.
    const serializedStages = JSON.stringify(harness.stages);
    expect(serializedStages).not.toContain(image.bytes.toString('base64').slice(0, 24));
    expect(serializedStages).not.toContain('http');
  });

  it('rejects a truncated/incomplete file on actual size mismatch and sends no verified ack', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);

    const truncatedPath = path.join(appAttachmentsDir, 'received_truncated.png');
    fs.writeFileSync(truncatedPath, image.bytes.slice(0, Math.floor(image.bytes.length / 2)));

    const outcome = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: truncatedPath },
      harness.deps
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('size_mismatch');
    expect(controlMessages(harness.sent, 'file_received_verified')).toHaveLength(0);
    expect((await getAttachment(manifest.attachment_id))?.transfer_status).toBe('failed');
    expect((await getAttachment(manifest.attachment_id))?.local_path).toBe('');
    expect(harness.stages.map((s) => s.stage)).toContain('FILE_TRANSFER_FAILED');
    expect(harness.stages.map((s) => s.stage)).not.toContain('FILE_RECEIVED_VERIFIED_SENT');
  });

  it('rejects a same-size corrupted file on SHA-256 mismatch and sends no verified ack', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);

    const corrupted = Buffer.from(image.bytes);
    corrupted[Math.floor(corrupted.length / 2)] ^= 0xff;
    const corruptedPath = path.join(appAttachmentsDir, 'received_corrupted.png');
    fs.writeFileSync(corruptedPath, corrupted);
    expect(fs.statSync(corruptedPath).size).toBe(image.size);

    const outcome = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: corruptedPath },
      harness.deps
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('sha256_mismatch');
    expect(controlMessages(harness.sent, 'file_received_verified')).toHaveLength(0);
    const row = await getAttachment(manifest.attachment_id);
    expect(row?.transfer_status).toBe('failed');
    expect(row?.sha256).toBe(manifest.sha256);
    expect(harness.stages.map((s) => s.stage)).not.toContain('FILE_RECEIVED_VERIFIED_SENT');
  });

  it('rejects missing, empty and no-path files and never sends FILE_RECEIVED_VERIFIED', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);

    const missingPath = path.join(appAttachmentsDir, 'does-not-exist.png');
    const missing = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: missingPath },
      harness.deps
    );
    expect(missing.ok).toBe(false);
    expect(missing.reason).toBe('file_missing');

    // Reset to pending to test the next failure class.
    await updateAttachmentStatus(manifest.attachment_id, 'pending');
    const emptyPath = path.join(appAttachmentsDir, 'received_empty.png');
    fs.writeFileSync(emptyPath, Buffer.alloc(0));
    const empty = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: emptyPath },
      harness.deps
    );
    expect(empty.ok).toBe(false);
    expect(empty.reason).toBe('size_mismatch');

    await updateAttachmentStatus(manifest.attachment_id, 'pending');
    const noPath = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: '' },
      harness.deps
    );
    expect(noPath.ok).toBe(false);
    expect(noPath.reason).toBe('missing_local_file');

    expect(controlMessages(harness.sent, 'file_received_verified')).toHaveLength(0);
    expect((await getAttachment(manifest.attachment_id))?.transfer_status).toBe('failed');
  });

  it('verifies the actual file on disk even if a manifest lies about size or SHA', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();

    // Manifest claims wrong SHA with correct real size -> rejected by SHA check.
    const badShaManifest = await buildManifestFor(image, { attachmentId: 'att-bad-sha' });
    badShaManifest.sha256 = 'b'.repeat(64);
    await deliverManifestEnvelope(badShaManifest, harness);
    const destPath = placeReceivedFile(image.sourcePath);
    const badSha = await handleIncomingFileCompleted(
      { transferId: badShaManifest.transfer_id, endpointId: ENDPOINT_ID, localPath: destPath },
      harness.deps
    );
    expect(badSha.ok).toBe(false);
    expect(badSha.reason).toBe('sha256_mismatch');

    // Manifest claims wrong size -> rejected by actual size check even if SHA matches.
    const badSizeManifest = await buildManifestFor(image, {
      attachmentId: 'att-bad-size',
      transferId: 'transfer-bad-size',
    });
    badSizeManifest.file_size = image.size + 1;
    await deliverManifestEnvelope(badSizeManifest, harness);
    const badSize = await handleIncomingFileCompleted(
      { transferId: badSizeManifest.transfer_id, endpointId: ENDPOINT_ID, localPath: destPath },
      harness.deps
    );
    expect(badSize.ok).toBe(false);
    expect(badSize.reason).toBe('size_mismatch');
    expect(controlMessages(harness.sent, 'file_received_verified')).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ //
// 10. Recovery behavior when the transfer fails or the app restarts
// ------------------------------------------------------------------ //

describe('recovery after transfer failure or app restart', () => {
  it('marks a failed incoming transfer failed and accepts a retried manifest', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);

    const ended = await handleIncomingTransferEnded(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, status: 'failed', error: 'link lost' },
      harness.deps
    );
    expect(ended.ok).toBe(true);
    expect((await getAttachment(manifest.attachment_id))?.transfer_status).toBe('failed');

    // Sender retries with the same IDs: no longer rejected as duplicate.
    const retry = await deliverManifestEnvelope(manifest, harness);
    expect(retry.outcome.ok).toBe(true);
    expect((await getAttachment(manifest.attachment_id))?.transfer_status).toBe('pending');
    expect(harness.prepared).toHaveLength(2);
    expect(controlMessages(harness.sent, 'file_ready')).toHaveLength(2);
  });

  it('recovers a pending incoming transfer after an app restart and rejects stale completion', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);
    expect((await getAttachment(manifest.attachment_id))?.transfer_status).toBe('pending');

    // App restart: close and reopen SQLite, fresh receiver instance.
    await closeDb();
    const restarted = createHarness();
    const recovery = await recoverPendingIncomingTransfers(restarted.deps);
    expect(recovery).toEqual({ recovered: 1, attachmentIds: [manifest.attachment_id] });
    expect((await getAttachment(manifest.attachment_id))?.transfer_status).toBe('failed');

    // A completion event for the interrupted transfer is rejected.
    const destPath = placeReceivedFile(image.sourcePath);
    const stale = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: destPath },
      restarted.deps
    );
    expect(stale.ok).toBe(false);
    expect(stale.reason).toBe('invalid_state');

    // Sender's retried manifest is accepted after recovery.
    const retry = await deliverManifestEnvelope(manifest, restarted);
    expect(retry.outcome.ok).toBe(true);
    const retriedPath = placeReceivedFile(image.sourcePath, 'received_retry.png');
    const completed = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: retriedPath },
      restarted.deps
    );
    expect(completed.ok).toBe(true);
    expect(controlMessages(restarted.sent, 'file_received_verified')).toHaveLength(1);
  });

  it('leaves completed incoming attachments untouched after an app restart', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);
    const destPath = placeReceivedFile(image.sourcePath);
    const completed = await handleIncomingFileCompleted(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, localPath: destPath },
      harness.deps
    );
    expect(completed.ok).toBe(true);

    await closeDb();
    const restarted = createHarness();
    const recovery = await recoverPendingIncomingTransfers(restarted.deps);
    expect(recovery.recovered).toBe(0);
    const row = await getAttachment(manifest.attachment_id);
    expect(row?.transfer_status).toBe('completed');
    expect(row?.local_path).toBe(destPath);
    expect(await calculateFileSha256(destPath)).toBe(manifest.sha256);
  });

  it('marks a cancelled incoming transfer cancelled', async () => {
    const harness = createHarness();
    const image = await makeSourceImage();
    const manifest = await buildManifestFor(image);
    await deliverManifestEnvelope(manifest, harness);

    const ended = await handleIncomingTransferEnded(
      { transferId: manifest.transfer_id, endpointId: ENDPOINT_ID, status: 'cancelled' },
      harness.deps
    );
    expect(ended.ok).toBe(true);
    expect((await getAttachment(manifest.attachment_id))?.transfer_status).toBe('cancelled');
  });
});

// ------------------------------------------------------------------ //
// Production wiring: screen must call the receiver module exercised above
// ------------------------------------------------------------------ //

describe('production wiring', () => {
  const root = path.resolve(__dirname, '../..');
  const screenSource = fs.readFileSync(path.join(root, 'src/screens/MessagingScreen.tsx'), 'utf8');
  const receiverSource = fs.readFileSync(path.join(root, 'src/messaging/receiverFlow.ts'), 'utf8');
  const kotlinSource = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/com/disastermesh/meshtransport/MeshTransportModule.kt'),
    'utf8'
  );

  it('MessagingScreen delegates incoming processing to receiverFlow.ts', () => {
    expect(screenSource).toContain("from '../messaging/receiverFlow'");
    expect(screenSource).toContain('processIncomingManifest(');
    expect(screenSource).toContain('processIncomingFileCompleted(');
    expect(screenSource).toContain('processIncomingTransferEnded(');
    expect(screenSource).toContain('recoverPendingIncomingTransfers(');
    expect(screenSource).toContain('inspectReceivedLocalFile');
    expect(screenSource).not.toContain('knownTransferIds');
  });

  it('receiver checks the actual local file size and native SHA-256', () => {
    expect(screenSource).toContain('FileSystem.getInfoAsync(localUriFromPath(localPath))');
    expect(screenSource).toContain('transportBridge.computeFileSha256(localPathFromUri(localPath))');
    expect(receiverSource).toContain('inspectLocalFile');
    expect(receiverSource).toContain("FILE_RECEIVED_VERIFIED");
  });

  it('converts plain native file paths to file:// URIs for expo-file-system', () => {
    expect(localUriFromPath('/data/user/0/app/files/attachments/received_1')).toBe(
      'file:///data/user/0/app/files/attachments/received_1'
    );
    expect(localUriFromPath('file:///data/user/0/app/files/a.png')).toBe(
      'file:///data/user/0/app/files/a.png'
    );
    expect(localUriFromPath('')).toBe('');
  });

  it('debug receiver test module is in the debug source set only and gated by __DEV__', () => {
    const debugKotlin = path.join(
      root,
      'android/app/src/debug/java/com/disastermesh/meshtransport/DebugReceiverTestModule.kt'
    );
    expect(fs.existsSync(debugKotlin)).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          root,
          'android/app/src/main/java/com/disastermesh/meshtransport/DebugReceiverTestModule.kt'
        )
      )
    ).toBe(false);
    const mainAppSource = fs.readFileSync(
      path.join(root, 'android/app/src/main/java/com/disastermesh/mobile/MainApplication.kt'),
      'utf8'
    );
    expect(mainAppSource).toContain('if (!BuildConfig.DEBUG) return base');
    const debugRunnerSource = fs.readFileSync(
      path.join(root, 'src/debug/receiverDeviceTest.ts'),
      'utf8'
    );
    expect(debugRunnerSource).toContain('__DEV__');
    const appSource = fs.readFileSync(path.join(root, 'App.tsx'), 'utf8');
    expect(appSource).toMatch(/if \(!__DEV__\) return;/);
  });

  it('receiver uses persistent duplicate detection and restart recovery', () => {
    expect(receiverSource).toContain('getAttachmentByTransferId');
    expect(receiverSource).toContain('listIncomingAttachmentsByStatus');
    expect(receiverSource).toContain('recoverPendingIncomingTransfers');
  });

  it('native Kotlin still copies incoming FILE payloads into app filesDir', () => {
    expect(kotlinSource).toContain('File(reactApplicationContext.filesDir, "attachments")');
    expect(kotlinSource).toContain('received_${payloadId}');
    expect(kotlinSource).toContain('computeFileSha256Native(destFile.absolutePath)');
  });

  it('native Kotlin emits onFileTransfer* event names with the casing the bridge expects', () => {
    expect(kotlinSource).toContain('val capitalized = if (eventName.isEmpty()) eventName else eventName.substring(0, 1).uppercase() + eventName.substring(1)');
    expect(kotlinSource).toContain('emitEvent("on$capitalized", body)');
  });

  it('production incoming copy uses ContentResolver.openInputStream in a named method', () => {
    expect(kotlinSource).toContain('private fun copyIncomingPayloadToAppStorage(');
    expect(kotlinSource).toContain('contentResolver.openInputStream(uri)');
    expect(kotlinSource).toContain('copyIncomingPayloadToAppStorage(payloadId, uriString, totalBytes)');
  });

  it('debug content:// test provider lives only in the debug source set', () => {
    const debugProvider = path.join(
      root,
      'android/app/src/debug/java/com/disastermesh/meshtransport/DebugReceiverContentProvider.kt'
    );
    expect(fs.existsSync(debugProvider)).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          root,
          'android/app/src/main/java/com/disastermesh/meshtransport/DebugReceiverContentProvider.kt'
        )
      )
    ).toBe(false);
    const debugManifest = fs.readFileSync(
      path.join(root, 'android/app/src/debug/AndroidManifest.xml'),
      'utf8'
    );
    expect(debugManifest).toContain('android:authorities="com.disastermesh.mobile.debug.receiver-test"');
    expect(debugManifest).toContain('DebugReceiverContentProvider');
    const mainManifest = fs.readFileSync(
      path.join(root, 'android/app/src/main/AndroidManifest.xml'),
      'utf8'
    );
    expect(mainManifest).not.toContain('DebugReceiverContentProvider');
    expect(mainManifest).not.toContain('debug.receiver-test');
    const debugModuleSource = fs.readFileSync(
      path.join(
        root,
        'android/app/src/debug/java/com/disastermesh/meshtransport/DebugReceiverTestModule.kt'
      ),
      'utf8'
    );
    expect(debugModuleSource).toContain('DebugReceiverContentProvider.contentUriFor');
    expect(debugModuleSource).not.toContain('Uri.fromFile');
  });
});
