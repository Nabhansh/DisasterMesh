/**
 * Debug-only local receiver pipeline test for one physical Android device.
 *
 * NOT a Nearby phone-to-phone transfer test. It injects a locally generated
 * PNG through the production native incoming-file path (ContentResolver copy
 * into app filesDir/attachments, native SHA-256, fileTransferCompleted event)
 * and runs the production receiver logic in src/messaging/receiverFlow.ts
 * against the real Android SQLite database and real files on disk.
 *
 * This module is called only when __DEV__ is true, and the native
 * DebugReceiverTest module exists only in debug builds (android/app/src/debug).
 */

import { NativeModules } from 'react-native';
import * as FileSystem from 'expo-file-system';
import {
  initDb,
  upsertAttachment,
  getAttachment,
  getAttachmentByTransferId,
  listIncomingAttachmentsByStatus,
  updateAttachmentStatus,
  getLocalDeviceId,
} from '../persistence';
import {
  handleIncomingManifest,
  handleIncomingFileCompleted,
  type IncomingReceiverDeps,
  type ReceiverFileProbe,
} from '../messaging/receiverFlow';
import {
  buildFileManifestEnvelope,
  extractManifest,
  parseTransferControl,
  localPathFromUri,
  localUriFromPath,
  isValidSha256,
} from '../messaging/attachmentFlow';
import {
  parseIncomingEnvelope,
  generateManifest,
  formatFileSize,
} from '../messaging/helpers';
import { transportBridge } from '../transport/bridge';
import {
  generateAttachmentId,
  generateMessageId,
  generateTransferId,
} from '../utils/ids';

const LOG_PREFIX = '[DM_RECEIVER_TEST]';
const ENDPOINT_PREFIX = 'DM-LOCAL-TEST-';

interface CheckResult {
  id: string;
  name: string;
  pass: boolean;
  detail?: string;
}

interface ScenarioResult {
  scenario: string;
  pass: boolean;
  checks: CheckResult[];
  error?: string;
}

interface DebugApi {
  isRequested(): Promise<string | null>;
  createTestImage(width: number, height: number, name: string): Promise<{
    path: string;
    size: number;
    width: number;
    height: number;
  }>;
  deliverIncomingFile(
    endpointId: string,
    sourcePath: string,
    variant: string
  ): Promise<{
    payload_id: string;
    payload_file: string;
    content_uri: string;
    variant: string;
  }>;
  resetCapturedMessages(): Promise<boolean>;
  getCapturedMessages(): Promise<Array<{ endpoint_id: string; message: string }>>;
  decodeImage(path: string): Promise<{ ok: boolean; width: number; height: number }>;
}

let alreadyRan = false;

function log(message: string, meta?: Record<string, unknown>): void {
  if (meta) {
    console.log(`${LOG_PREFIX} ${message} ${JSON.stringify(meta)}`);
  } else {
    console.log(`${LOG_PREFIX} ${message}`);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function inspectLocalFile(localPath: string): Promise<ReceiverFileProbe> {
  try {
    const info = await FileSystem.getInfoAsync(localUriFromPath(localPath));
    if (!info.exists) return { exists: false, size: 0, sha256: '' };
    const size = (info as { size?: number }).size ?? 0;
    const computed = await transportBridge.computeFileSha256(localPathFromUri(localPath));
    const sha256 = isValidSha256(computed) ? computed : '';
    return { exists: true, size, sha256 };
  } catch (e) {
    log('inspectLocalFile failed', { path: localPath, error: String(e) });
    return { exists: false, size: 0, sha256: '' };
  }
}

function makeDeps(stages: Array<{ stage: string; meta: Record<string, unknown> }>, deviceId: string): IncomingReceiverDeps {
  return {
    store: {
      initDb,
      upsertAttachment,
      getAttachment,
      getAttachmentByTransferId,
      listIncomingAttachmentsByStatus,
      updateAttachmentStatus,
    },
    prepareIncomingTransfer: transportBridge.prepareIncomingTransfer,
    sendMessage: transportBridge.sendMessage,
    inspectLocalFile,
    getLocalDeviceId: () => deviceId,
    onStage: (stage, meta) => {
      stages.push({ stage, meta });
      log(`stage ${stage}`, meta);
    },
  };
}

function addCheck(
  checks: CheckResult[],
  id: string,
  name: string,
  pass: boolean,
  detail?: string
): void {
  checks.push({ id, name, pass, detail });
  log(`CHECK ${id} ${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

async function readCaptured(api: DebugApi): Promise<Array<{ endpoint_id: string; message: string }>> {
  return api.getCapturedMessages();
}

function capturedControls(
  messages: Array<{ endpoint_id: string; message: string }>
): Array<{ type: string; transfer_id?: string; attachment_id?: string; sha256?: string; endpoint_id: string }> {
  const out: Array<{ type: string; transfer_id?: string; attachment_id?: string; sha256?: string; endpoint_id: string }> = [];
  for (const item of messages) {
    const envelope = parseIncomingEnvelope(item.message);
    const control = parseTransferControl(item.message, envelope);
    if (control) {
      out.push({
        type: control.type,
        transfer_id: control.transfer_id,
        attachment_id: control.attachment_id,
        sha256: control.sha256,
        endpoint_id: item.endpoint_id,
      });
    }
  }
  return out;
}

async function runScenario(
  api: DebugApi,
  scenario: string,
  variant: 'valid' | 'corrupt' | 'truncated' | 'missing_content' | 'invalid_uri',
  deviceId: string,
  documentDir: string
): Promise<ScenarioResult> {
  const checks: CheckResult[] = [];
  const stages: Array<{ stage: string; meta: Record<string, unknown> }> = [];
  const endpointId = `${ENDPOINT_PREFIX}${scenario}-${Date.now()}`;
  const transferId = generateTransferId();
  const attachmentId = generateAttachmentId();
  const messageId = generateMessageId();

  try {
    log(`SCENARIO START ${scenario}`, { variant, endpoint_id: endpointId, transfer_id: transferId });
    const image = await api.createTestImage(
      96,
      64,
      `test_${scenario}_${Date.now()}.png`
    );
    const sourceInfo = await FileSystem.getInfoAsync(localUriFromPath(image.path));
    if (!sourceInfo.exists) throw new Error('Generated source image does not exist');
    const sourceSize = (sourceInfo as { size?: number }).size ?? 0;
    const sourceSha = await transportBridge.computeFileSha256(localPathFromUri(image.path));
    if (!isValidSha256(sourceSha)) throw new Error('Could not hash generated image');
    log('generated real PNG on device', {
      path: image.path,
      size: sourceSize,
      sha256: sourceSha,
      width: image.width,
      height: image.height,
    });

    // Production manifest + production envelope parsing path.
    const manifest = generateManifest({
      attachment_id: attachmentId,
      message_id: messageId,
      transfer_id: transferId,
      media_type: 'photo',
      mime_type: 'image/png',
      filename: `test_${scenario}.png`,
      file_size: sourceSize,
      sha256: sourceSha,
      timestamp: new Date().toISOString(),
      sender_id: 'device-oppo-local-sender',
    });
    const envelope = buildFileManifestEnvelope({
      manifest,
      messageId,
      senderId: manifest.sender_id,
      destinationId: endpointId,
    });
    const parsedEnvelope = parseIncomingEnvelope(JSON.stringify(envelope));
    const parsedManifest = extractManifest(parsedEnvelope);
    if (!parsedManifest) throw new Error('Production manifest extraction failed');

    const deps = makeDeps(stages, deviceId);
    await api.resetCapturedMessages();

    // Receiver manifest handling (production receiverFlow + real SQLite).
    const manifestOutcome = await handleIncomingManifest(parsedManifest, endpointId, deps);
    const pendingRow = await getAttachmentByTransferId(transferId);
    addCheck(
      checks,
      'manifest_pipeline',
      'Incoming manifest reached production receiver pipeline and persisted pending state',
      manifestOutcome.ok === true &&
        pendingRow?.transfer_status === 'pending' &&
        pendingRow?.direction === 'incoming' &&
        pendingRow?.local_path === '' &&
        stages.some((s) => s.stage === 'MANIFEST_RECEIVED') &&
        stages.some((s) => s.stage === 'MANIFEST_PERSISTED'),
      `ok=${manifestOutcome.ok} reason=${manifestOutcome.reason ?? 'none'} pending=${pendingRow?.transfer_status ?? 'missing'}`
    );

    // Listen for the production native fileTransferCompleted event.
    let resolveEvent: ((value: any) => void) | null = null;
    const eventPromise = new Promise<any>((resolve) => {
      resolveEvent = resolve;
    });
    const subscription = transportBridge.onFileTransferEvent(async (event) => {
      const payload = event.payload as Record<string, any>;
      if (
        event.type === 'fileTransferCompleted' &&
        payload?.direction === 'incoming' &&
        payload?.transfer_id === transferId
      ) {
        let outcome: any = null;
        try {
          outcome = await handleIncomingFileCompleted(
            {
              transferId: String(payload.transfer_id || ''),
              endpointId,
              localPath: String(payload.local_path || ''),
            },
            deps
          );
        } catch (e) {
          outcome = { ok: false, reason: 'receiver_exception', error: String(e) };
        }
        resolveEvent?.({ payload, outcome });
      }
    });

    let eventData: any;
    let delivery: { payload_id: string; payload_file: string; content_uri: string; variant: string } | null = null;
    try {
      delivery = await api.deliverIncomingFile(endpointId, image.path, variant);
      log('delivery accepted by native debug injector', {
        scenario,
        payload_id: delivery.payload_id,
        content_uri: delivery.content_uri,
        variant: delivery.variant,
      });
      eventData = await withTimeout(eventPromise, 15000, `incoming file event (${scenario})`);
    } finally {
      subscription.remove();
    }

    const payload = eventData.payload as Record<string, any>;
    const outcome = eventData.outcome as ReceiverOutcomeLike;
    const receivedPath = String(payload.local_path || '');
    const appAttachmentsPrefix = `${localPathFromUri(documentDir)}attachments${'/'}`;
    const nativeReportedSize = Number(payload.file_size || 0);
    const nativeReportedSha = typeof payload.sha256 === 'string' ? payload.sha256 : '';
    const destInfo = receivedPath ? await FileSystem.getInfoAsync(localUriFromPath(receivedPath)) : { exists: false };
    const destSize = (destInfo as { size?: number }).size ?? 0;
    const destSha = receivedPath && destInfo.exists
      ? await transportBridge.computeFileSha256(localPathFromUri(receivedPath))
      : '';
    const stored = await getAttachment(attachmentId);
    const storedByTransfer = await getAttachmentByTransferId(transferId);
    const captured = await readCaptured(api);
    const controls = capturedControls(captured);
    const readyControls = controls.filter((c) => c.type === 'file_ready');
    const verifiedControls = controls.filter((c) => c.type === 'file_received_verified');

    log('native event', {
      scenario,
      transfer_id: payload.transfer_id,
      local_path: receivedPath,
      native_file_size: nativeReportedSize,
      native_sha256: nativeReportedSha,
      payload_id: payload.payload_id,
    });
    log('receiver outcome', {
      scenario,
      ok: outcome?.ok,
      reason: outcome?.reason,
      error: outcome?.error,
      status: stored?.transfer_status,
      local_path: stored?.local_path,
      file_size: stored?.file_size,
      sha256: stored?.sha256,
      file_size_label: stored ? formatFileSize(stored.file_size) : '',
    });

    // 1. Injected attachment reached receiver pipeline.
    const contentUri = delivery?.content_uri || '';
    const expectedUriPrefix =
      variant === 'invalid_uri'
        ? 'content://invalid.debug.provider.invalid/'
        : 'content://com.disastermesh.mobile.debug.receiver-test/';
    addCheck(
      checks,
      'content_uri_used',
      'Simulated payload was supplied as a real Android content:// URI',
      contentUri.startsWith(expectedUriPrefix),
      `content_uri=${contentUri}`
    );
    addCheck(
      checks,
      'pipeline_reached',
      'Injected attachment reached production receiver completion pipeline',
      payload.direction === 'incoming' &&
        payload.transfer_id === transferId &&
        !!outcome &&
        stages.some((s) => s.stage === 'FILE_TRANSFER_COMPLETED'),
      `transfer_id=${payload.transfer_id} local_path=${receivedPath}`
    );

    // 2. File copied into app-managed storage by production native code.
    if (variant === 'valid' || variant === 'corrupt' || variant === 'truncated') {
      addCheck(
        checks,
        'app_storage_copy',
        'Production ContentResolver copy wrote the content:// payload into app-managed storage',
        receivedPath === `${appAttachmentsPrefix}received_${payload.payload_id}` &&
          receivedPath.startsWith(appAttachmentsPrefix) &&
          !!destInfo.exists,
        `path=${receivedPath} exists=${!!destInfo.exists} size=${destSize} prefix=${appAttachmentsPrefix}`
      );
    } else {
      addCheck(
        checks,
        'invalid_content_not_stored',
        'Invalid or missing content:// URI did not produce a stored file',
        receivedPath === '' && !destInfo.exists,
        `path=${receivedPath} exists=${!!destInfo.exists}`
      );
    }

    if (variant === 'valid') {
      // 3. File size verified.
      addCheck(
        checks,
        'size_verified',
        'Actual file size on disk was verified against the manifest',
        outcome.ok === true &&
          destSize === manifest.file_size &&
          nativeReportedSize === manifest.file_size &&
          stages.some((s) => s.stage === 'FILE_SIZE_VERIFIED'),
        `manifest=${manifest.file_size} actual=${destSize} native=${nativeReportedSize}`
      );

      // 4. SHA-256 computed natively and compared against manifest.
      const shaMatch = !!destSha && destSha.toLowerCase() === manifest.sha256.toLowerCase();
      const nativeShaMatch = !!nativeReportedSha && nativeReportedSha.toLowerCase() === manifest.sha256.toLowerCase();
      addCheck(
        checks,
        'sha256_verified',
        'Native SHA-256 of stored file matched manifest SHA-256',
        outcome.ok === true &&
          shaMatch &&
          nativeShaMatch &&
          stages.some((s) => s.stage === 'SHA256_VERIFIED'),
        `manifest=${manifest.sha256} disk=${destSha} native=${nativeReportedSha}`
      );

      // 5. SQLite persistence.
      addCheck(
        checks,
        'sqlite_persisted',
        'Received attachment persisted as completed in SQLite with matching IDs, path, size and SHA-256',
        stored?.transfer_status === 'completed' &&
          stored?.attachment_id === attachmentId &&
          stored?.transfer_id === transferId &&
          stored?.message_id === messageId &&
          stored?.local_path === receivedPath &&
          stored?.file_size === manifest.file_size &&
          stored?.sha256?.toLowerCase() === manifest.sha256.toLowerCase() &&
          stored?.direction === 'incoming' &&
          stored?.endpoint_id === endpointId &&
          storedByTransfer?.attachment_id === attachmentId,
        `status=${stored?.transfer_status} path=${stored?.local_path} size=${stored?.file_size}`
      );

      // 6. Retrieval and displayability.
      let decoded: { ok: boolean; width: number; height: number } | null = null;
      try {
        decoded = receivedPath ? await api.decodeImage(receivedPath) : null;
      } catch (e) {
        log('decodeImage failed', { error: String(e) });
      }
      const completedRows = await listIncomingAttachmentsByStatus('completed');
      addCheck(
        checks,
        'retrieved_displayed',
        'Received attachment retrieved from SQLite and decoded as a displayable image',
        !!stored &&
          completedRows.some((a) => a.attachment_id === attachmentId) &&
          !!decoded &&
          decoded.ok === true &&
          decoded.width > 0 &&
          decoded.height > 0,
        `decoded=${JSON.stringify(decoded)} label=${stored ? formatFileSize(stored.file_size) : ''}`
      );

      // 8. FILE_RECEIVED_VERIFIED generated only after successful verification.
      const persistedIndex = stages.findIndex((s) => s.stage === 'ATTACHMENT_PERSISTED');
      const verifiedSentIndex = stages.findIndex((s) => s.stage === 'FILE_RECEIVED_VERIFIED_SENT');
      const verified = verifiedControls[0];
      addCheck(
        checks,
        'verified_ack_after_verification',
        'FILE_RECEIVED_VERIFIED generated once, after verification and persistence',
        verifiedControls.length === 1 &&
          readyControls.length === 1 &&
          verified?.transfer_id === transferId &&
          verified?.attachment_id === attachmentId &&
          verified?.sha256?.toLowerCase() === manifest.sha256.toLowerCase() &&
          verified?.endpoint_id === endpointId &&
          persistedIndex >= 0 &&
          verifiedSentIndex > persistedIndex &&
          outcome.ok === true,
        `ready=${readyControls.length} verified=${verifiedControls.length} stageOrder=${persistedIndex}<${verifiedSentIndex}`
      );
    } else {
      const expectedReason =
        variant === 'corrupt'
          ? 'sha256_mismatch'
          : variant === 'truncated'
            ? 'size_mismatch'
            : 'missing_local_file';
      // 7. Corrupted / truncated / invalid / missing content rejected.
      const label =
        variant === 'missing_content'
          ? 'Missing content:// payload'
          : variant === 'invalid_uri'
            ? 'Invalid content:// URI'
            : `Corrupted (${variant}) file`;
      addCheck(
        checks,
        'corrupted_rejected',
        `${label} rejected by production receiver verification`,
        outcome.ok === false &&
          outcome.reason === expectedReason &&
          stored?.transfer_status === 'failed' &&
          stored?.local_path === '' &&
          stages.some((s) => s.stage === 'FILE_TRANSFER_FAILED'),
        `reason=${outcome.reason} status=${stored?.transfer_status} path=${stored?.local_path}`
      );

      // 8. No FILE_RECEIVED_VERIFIED on rejection.
      addCheck(
        checks,
        'no_verified_ack',
        'No FILE_RECEIVED_VERIFIED generated for rejected file',
        verifiedControls.length === 0 &&
          readyControls.length === 1 &&
          !stages.some((s) => s.stage === 'FILE_RECEIVED_VERIFIED_SENT'),
        `ready=${readyControls.length} verified=${verifiedControls.length}`
      );
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    addCheck(checks, 'scenario_exception', 'Scenario completed without exception', false, message);
    log(`SCENARIO ERROR ${scenario}`, { error: message });
  }

  const pass = checks.length > 0 && checks.every((c) => c.pass);
  log(`SCENARIO ${scenario} ${pass ? 'PASS' : 'FAIL'}`);
  return { scenario, pass, checks };
}

interface ReceiverOutcomeLike {
  ok: boolean;
  reason?: string;
  error?: string;
}

/**
 * Run the local receiver pipeline test if (and only if):
 *  - the JS runtime is a development build (__DEV__), and
 *  - the native debug module exists (debug APK only), and
 *  - the activity was launched with `--es dm_receiver_test <value>`.
 */
export async function maybeRunReceiverDeviceTest(): Promise<void> {
  if (typeof __DEV__ === 'undefined' || !__DEV__) return;
  if (alreadyRan) return;
  const api = (NativeModules as any).DebugReceiverTest as DebugApi | undefined;
  if (!api || typeof api.isRequested !== 'function') return;
  let requested: string | null = null;
  try {
    requested = await api.isRequested();
  } catch (e) {
    log('not requested / unavailable', { error: String(e) });
    return;
  }
  if (!requested) return;
  alreadyRan = true;

  log('START', {
    mode: 'LOCAL_CONTENT_URI_RECEIVER_TEST',
    note: 'Not a Nearby phone-to-phone transfer test',
    requested,
  });
  const results: ScenarioResult[] = [];
  try {
    await initDb();
    const deviceId = await getLocalDeviceId();
    const documentDir = FileSystem.documentDirectory;
    if (!documentDir) throw new Error('FileSystem.documentDirectory is unavailable');
    log('environment', {
      device_id: deviceId,
      document_directory: documentDir,
      platform: 'android',
    });

    results.push(await runScenario(api, 'valid', 'valid', deviceId, documentDir));
    results.push(await runScenario(api, 'corrupt', 'corrupt', deviceId, documentDir));
    results.push(await runScenario(api, 'truncated', 'truncated', deviceId, documentDir));
    results.push(await runScenario(api, 'missing_content', 'missing_content', deviceId, documentDir));
    results.push(await runScenario(api, 'invalid_uri', 'invalid_uri', deviceId, documentDir));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log('RUNNER ERROR', { error: message });
    results.push({ scenario: 'runner', pass: false, checks: [], error: message });
  }

  const allPass = results.length > 0 && results.every((r) => r.pass);
  const summary = {
    kind: 'LOCAL_CONTENT_URI_RECEIVER_TEST_NOT_NEARBY',
    note: 'Single-device content:// URI receiver pipeline test. Not a real Nearby phone-to-phone transfer.',
    pass: allPass,
    timestamp: new Date().toISOString(),
    scenarios: results,
  };
  log(`RESULT ${JSON.stringify(summary)}`);
  try {
    const resultPath = `${FileSystem.documentDirectory}dm_receiver_test_result.json`;
    await FileSystem.writeAsStringAsync(resultPath, JSON.stringify(summary, null, 2));
    log('RESULT_FILE', { path: resultPath });
  } catch (e) {
    log('RESULT_FILE_ERROR', { error: String(e) });
  }
}
