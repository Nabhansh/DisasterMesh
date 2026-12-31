import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigation, useRoute } from '@react-navigation/native';
import {
  View,
  Text,
  TextInput,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  StatusBar,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system';
import { generateAttachmentId, generateTransferId, generateMessageId } from '../utils/ids';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/RootNavigator';
import type { MessageEnvelope, StoredMessage } from '../types';
import type { FileTransferManifest } from '../transport/types';
import { transportBridge } from '../transport/bridge';
import {
  getActiveDestination,
  validateDestination,
  sendToDestination,
  isUsableDestinationId,
} from '../transport/destination';
import {
  initDb,
  upsertMessage,
  updateMessageStatus,
  listMessages,
  recordSeen,
  isSeen,
  enqueueIncoming,
  enqueueOutgoing,
  getLocalDeviceId,
  upsertAttachment,
  getAttachment,
  getAttachmentByTransferId,
  listIncomingAttachmentsByStatus,
  updateAttachmentStatus,
} from '../persistence';
import {
  parseIncomingEnvelope,
  sortMessagesChronologically,
  storedMessageToBubble,
  formatTime24,
  formatDateSeparator,
  isSameDay,
  formatFileSize,
  parseFileTransferManifest,
  generateManifest,
  validateFileTransferManifest,
  sanitizeFilename,
} from '../messaging/helpers';
import {
  computeSendButtonDisabled,
  isValidSha256,
  localPathFromUri,
  localUriFromPath,
  buildFileManifestEnvelope,
  parseTransferControl,
  extractManifest,
  sendFileOnFileReady,
  SENDABLE_TRANSFER_STATUSES,
  type TransferControlMessage,
} from '../messaging/attachmentFlow';
import {
  handleIncomingManifest as processIncomingManifest,
  handleIncomingFileCompleted as processIncomingFileCompleted,
  handleIncomingTransferEnded as processIncomingTransferEnded,
  recoverPendingIncomingTransfers,
  type IncomingReceiverDeps,
  type ReceiverFileProbe,
} from '../messaging/receiverFlow';
import {
  ATTACHMENT_MENU_ITEMS,
  launchPickerForAction,
  mediaTypeForAction,
  isSupportedMediaMime,
  normalizeMimeType,
  type AttachmentAction,
} from '../messaging/attachmentActions';

type Route = NativeStackScreenProps<RootStackParamList, 'Messaging'>;

interface TransferState {
  transferId?: string;
  attachmentId?: string;
  endpointId?: string;
  messageId?: string;
  status: 'pending' | 'manifest_sent' | 'file_sent' | 'receiver_acked' | 'completed' | 'failed' | 'cancelled';
  direction: 'outgoing' | 'incoming';
  localPath?: string;
  filename?: string;
  fileSize?: number;
  mediaType?: 'photo' | 'video';
  mimeType?: string;
  sha256?: string;
  progress?: number;
}

/** Structured diagnostic log. Never include file contents or personal data. */
function logStage(stage: string, meta: Record<string, unknown>): void {
  console.log(stage, meta);
}

/**
 * Probe the received file on disk using production APIs: expo-file-system for
 * the real file size and the native Kotlin SHA-256 for the real checksum.
 */
async function inspectReceivedLocalFile(localPath: string): Promise<ReceiverFileProbe> {
  try {
    const info = await FileSystem.getInfoAsync(localUriFromPath(localPath));
    if (!info.exists) {
      return { exists: false, size: 0, sha256: '' };
    }
    const size = (info as { size?: number }).size ?? 0;
    let sha256 = '';
    try {
      const computed = await transportBridge.computeFileSha256(localPathFromUri(localPath));
      sha256 = isValidSha256(computed) ? computed : '';
    } catch (e) {
      console.warn('[Messaging] SHA-256 calculation failed for received file', e);
    }
    return { exists: true, size, sha256 };
  } catch (e) {
    console.warn('[Messaging] Failed to inspect received file', e);
    return { exists: false, size: 0, sha256: '' };
  }
}

interface MessageBubble {
  id: string;
  text: string;
  mine: boolean;
  status: string;
  time: string;
  timestamp: string;
}

const AVATAR_SIZE = 32;
const TOOLBAR_HEIGHT = 64;
const BUBBLE_MAX_WIDTH = '80%';
const BUBBLE_PADDING_V = 8;
const BUBBLE_PADDING_H = 12;
const BORDER_RADIUS = 12;

function getStatusIcon(status: string) {
  switch (status) {
    case 'queued': return 'clock';
    case 'sent': return 'check';
    case 'delivered': return 'double-check';
    case 'failed': return 'exclamation-circle';
    default: return null;
  }
}

function getInitials(name?: string): string {
  if (!name) return 'DM';
  const parts = name.split(' ');
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return parts[0] ? parts[0][0].toUpperCase() : 'DM';
}

export const MessagingScreen: React.FC<Route> = () => {
  const navigation = useNavigation();
  const route = useRoute();
  const params = route.params as { destinationId?: string; destinationName?: string } | undefined;
  const active = getActiveDestination();
  const destinationId = params?.destinationId || active?.endpointId;
  const destinationName = params?.destinationName || active?.deviceName;
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<MessageBubble[]>([]);
  const [destinationConnected, setDestinationConnected] = useState<boolean | null>(null);
  const [localDeviceId, setLocalDeviceId] = useState<string>('');
  const [attachment, setAttachment] = useState<{
    uri: string;
    filename: string;
    fileSize: number;
    mediaType: 'photo' | 'video';
    mimeType: string;
    attachmentId: string;
  } | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [transferState, setTransferState] = useState<TransferState | null>(null);
  const bottomRef = useRef<ScrollView>(null);
  const transferStateRef = useRef<TransferState | null>(null);
  const isSendingRef = useRef<boolean>(false);
  const [isSending, setIsSending] = useState(false);

  // Keep the ref in sync immediately so fast native events see fresh state.
  const applyTransferState = useCallback((next: TransferState | null) => {
    transferStateRef.current = next;
    setTransferState(next);
  }, []);
  const patchTransferState = useCallback((patch: Partial<TransferState>) => {
    const current = transferStateRef.current;
    if (!current) return;
    const next = { ...current, ...patch };
    transferStateRef.current = next;
    setTransferState(next);
  }, []);

  // Get the local device ID on mount.
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await initDb();
        const id = await getLocalDeviceId();
        if (mounted) setLocalDeviceId(id);
      } catch (e) {
        console.warn('[Messaging] failed to get local device ID', e);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // Load persisted conversation history on mount / when destination changes.
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await initDb();
        if (!isUsableDestinationId(destinationId)) {
          if (mounted) setMessages([]);
          return;
        }
        const stored = await listMessages({ destination_id: destinationId, limit: 500 });
        const sorted = sortMessagesChronologically(stored);
        const bubbles = sorted.map((m) => storedMessageToBubble(m, localDeviceId));
        if (mounted) setMessages(bubbles);
      } catch (e) {
        console.warn('[Messaging] failed to load history', e);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [destinationId, localDeviceId]);

  // Platform dependencies for the production receiver logic in receiverFlow.ts.
  const buildReceiverDeps = useCallback(
    (): IncomingReceiverDeps => ({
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
      inspectLocalFile: inspectReceivedLocalFile,
      getLocalDeviceId: () => localDeviceId || 'local-device',
      onStage: logStage,
    }),
    [localDeviceId]
  );

  // Restart recovery: mark interrupted pending incoming transfers as failed.
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const recovered = await recoverPendingIncomingTransfers(buildReceiverDeps());
        if (mounted && recovered.recovered > 0) {
          console.warn('[Messaging] Recovered interrupted incoming transfers', {
            count: recovered.recovered,
          });
        }
      } catch (e) {
        console.warn('[Messaging] Incoming transfer recovery failed', e);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [buildReceiverDeps]);

  // Receiver: validate, persist the manifest, then send FILE_READY.
  const handleIncomingManifest = useCallback(
    async (manifest: FileTransferManifest, endpointId: string) => {
      try {
        if (!manifest) return;
        const result = await processIncomingManifest(manifest, endpointId, buildReceiverDeps());
        if (!result.ok) {
          console.warn('[Messaging] Incoming manifest rejected', {
            transfer_id: manifest.transfer_id,
            reason: result.reason,
            error: result.error,
          });
          if (!result.duplicate) {
            Alert.alert('Transfer failed', result.error || 'Received an invalid file manifest.');
          }
          return;
        }
        const pending = result.pending;
        if (!pending) return;
        applyTransferState({
          transferId: pending.transferId,
          attachmentId: pending.attachmentId,
          endpointId: pending.endpointId,
          messageId: pending.messageId,
          status: 'manifest_sent',
          direction: 'incoming',
          localPath: '',
          filename: pending.filename,
          fileSize: pending.fileSize,
          sha256: pending.sha256,
          mediaType: pending.mediaType,
          mimeType: pending.mimeType,
        });
      } catch (e) {
        console.warn('[Messaging] Incoming manifest handling failed', e);
        Alert.alert('Transfer failed', (e as Error).message || 'Failed to handle incoming file manifest.');
      }
    },
    [applyTransferState, buildReceiverDeps]
  );

  // Sender: match FILE_READY to the pending transfer and call native sendFile().
  const handleFileReadyControl = useCallback(
    async (control: TransferControlMessage, endpointId: string, messageId?: string) => {
      const pending = transferStateRef.current;
      logStage('FILE_READY_RECEIVED', {
        message_id: messageId || pending?.messageId,
        transfer_id: control.transfer_id,
        endpoint_id: endpointId,
      });
      const outcome = await sendFileOnFileReady({
        transferId: control.transfer_id,
        endpointId,
        pending: pending
          ? {
              transferId: pending.transferId || '',
              endpointId: pending.endpointId,
              localPath: pending.localPath,
              status: pending.status,
            }
          : null,
        sendFile: transportBridge.sendFile,
        onStage: (stage, meta) =>
          logStage(stage, { message_id: pending?.messageId, ...meta }),
      });
      if (!outcome.ok) {
        console.warn('[Messaging] FILE_READY handling failed', {
          transfer_id: control.transfer_id,
          error: outcome.error,
        });
        logStage('FILE_TRANSFER_FAILED', {
          message_id: pending?.messageId,
          transfer_id: control.transfer_id,
          endpoint_id: endpointId,
          error: outcome.error,
        });
        if (pending?.transferId === control.transfer_id) {
          patchTransferState({ status: 'failed' });
        }
        Alert.alert('Transfer failed', outcome.error || 'Failed to send file payload.');
        return;
      }
      if (outcome.duplicate) return;
      if (pending?.transferId === control.transfer_id) {
        patchTransferState({ status: 'file_sent' });
      }
    },
    [patchTransferState]
  );

  // Sender: receiver verified the file. Mark the transfer complete.
  const handleFileVerifiedControl = useCallback(
    (control: TransferControlMessage, endpointId: string) => {
      const pending = transferStateRef.current;
      if (!pending || pending.transferId !== control.transfer_id) return;
      logStage('FILE_TRANSFER_COMPLETED', {
        message_id: pending.messageId || control.transfer_id,
        transfer_id: control.transfer_id,
        endpoint_id: endpointId,
        verified: true,
      });
      patchTransferState({ status: 'completed', progress: 100 });
      setAttachment(null);
      Alert.alert('Transfer verified', 'File received and verified successfully.');
    },
    [patchTransferState]
  );

  // Connection status + incoming message subscription.
  useEffect(() => {
    let mounted = true;
    if (!isUsableDestinationId(destinationId)) {
      setDestinationConnected(null);
      return;
    }
    validateDestination({
      destinationId,
      getConnectedDevices: transportBridge.getConnectedDevices,
    })
      .then((result) => {
        if (!mounted) return;
        setDestinationConnected(result.ok);
      })
      .catch(() => {
        if (mounted) setDestinationConnected(false);
      });
    const sub = transportBridge.onTransportEvent(async (event) => {
      const id = (event.payload as any)?.endpoint_id;
      if (event.type === 'onDisconnected') {
        if (id === destinationId) setDestinationConnected(false);
        return;
      }
      if (event.type === 'onConnectionResult' && (event.payload as any)?.status === 'connected') {
        if (id === destinationId) setDestinationConnected(true);
        return;
      }
      if (event.type === 'onMessageReceived') {
        // Only handle messages for this conversation.
        if (id !== destinationId) return;
        const raw = typeof (event.payload as any)?.message === 'string' ? (event.payload as any).message : '';
        const envelope = parseIncomingEnvelope(raw);

        // Transfer control messages (FILE_READY / FILE_RECEIVED_VERIFIED).
        const control = parseTransferControl(raw, envelope);
        if (control) {
          if (control.type === 'file_ready') {
            await handleFileReadyControl(control, destinationId as string, envelope?.message_id);
          } else {
            handleFileVerifiedControl(control, destinationId as string);
          }
          return;
        }

        // File manifest (manifest lives inside payload.manifest).
        const manifest = extractManifest(envelope);
        if (manifest) {
          await handleIncomingManifest(manifest, destinationId as string);
          return;
        }

        if (!envelope) {
          console.warn('[Messaging] invalid incoming envelope');
          return;
        }
        try {
          await initDb();
          // Deduplicate using the unique message id (idempotent persistence).
          const seen = await isSeen(envelope.message_id);
          const now = new Date().toISOString();
          if (!seen) {
            await upsertMessage({
              ...envelope,
              // Key the conversation by the remote endpoint id.
              destination_id: destinationId,
              status: 'delivered',
              direction: 'incoming',
              // Preserve the original sender timestamp from the envelope.
              created_at: envelope.timestamp,
              updated_at: now,
            });
            await recordSeen(envelope.message_id, id);
            await enqueueIncoming({
              message_id: envelope.message_id,
              status: 'processed',
              processed_at: now,
              created_at: now,
              updated_at: now,
            });
          }
          if (!mounted) return;
          // Avoid duplicate display if already shown.
          setMessages((prev) => {
            if (prev.some((m) => m.id === envelope.message_id)) return prev;
            // Determine position to insert: after any existing messages from same sender at the end,
            // or at the correct chronological position.
            const newBubble = storedMessageToBubble({
              ...envelope,
              destination_id: destinationId,
              status: 'delivered',
              direction: 'incoming',
              created_at: envelope.timestamp,
              updated_at: now,
            } as StoredMessage, localDeviceId);
            return [...prev, newBubble];
          });
        } catch (e) {
          console.warn('[Messaging] failed to persist incoming message', e);
        }
      }
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, [destinationId, localDeviceId, handleIncomingManifest, handleFileReadyControl, handleFileVerifiedControl]);

  const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB

  const pickMedia = useCallback(
    async (mediaType: 'photo' | 'video', source: 'library' | 'camera' = 'library') => {
      try {
        const action: AttachmentAction =
          source === 'camera' ? 'camera' : mediaType === 'photo' ? 'photos' : 'videos';
        const result = await launchPickerForAction(action, ImagePicker);

        if (result.error === 'permission') {
          Alert.alert('Camera permission needed', 'Allow camera access to take a photo.');
          return;
        }
        if (result.error === 'unavailable') {
          Alert.alert('Camera not available', 'This device does not support the camera picker.');
          return;
        }
        if (result.canceled) {
          // Cancelling the system picker is not an error.
          return;
        }

        const asset = result.assets && result.assets[0];
        if (!asset || !asset.uri) {
          return;
        }

        const pickedMediaType = mediaTypeForAction(action);
        if (pickedMediaType !== mediaType) {
          Alert.alert('Unsupported file type', 'The selected file does not match the requested media type.');
          return;
        }

        const detectedMime =
          asset.mimeType ??
          (asset.type === 'video' ? 'video/mp4' : asset.type === 'image' ? 'image/jpeg' : undefined);
        if (!isSupportedMediaMime(detectedMime, pickedMediaType)) {
          Alert.alert(
            'Unsupported file type',
            pickedMediaType === 'photo' ? 'Please select an image file.' : 'Please select a video file.'
          );
          return;
        }
        const mimeType = normalizeMimeType(detectedMime, pickedMediaType);

        // Generate unique IDs
        const attachmentId = generateAttachmentId();
        const transferId = generateTransferId();

        // Copy to app-managed storage
        const sanitized = sanitizeFilename(asset.fileName || `media_${Date.now()}`);
        const destDir = `${FileSystem.documentDirectory}attachments/`;
        const destPath = `${destDir}${attachmentId}_${sanitized}`;
        const filename = asset.fileName || sanitized;

        // Ensure directory exists
        const dirInfo = await FileSystem.getInfoAsync(destDir);
        if (!dirInfo.exists) {
          await FileSystem.makeDirectoryAsync(destDir, { intermediates: true });
        }

        // Copy file
        await FileSystem.copyAsync({
          from: asset.uri,
          to: destPath,
        });

        // Verify the copied file and read its real size.
        // Some Android pickers omit asset.fileSize, so use the copied file size.
        const fileInfo = await FileSystem.getInfoAsync(destPath);
        if (!fileInfo.exists) {
          Alert.alert('Storage error', 'Failed to copy file. Please try again.');
          return;
        }
        const copiedSize = (fileInfo as { size?: number }).size || 0;
        const fileSize = copiedSize > 0 ? copiedSize : asset.fileSize || 0;
        if (fileSize <= 0) {
          Alert.alert('Storage error', 'Could not read the selected file. Please try again.');
          return;
        }
        if (fileSize > MAX_FILE_SIZE) {
          Alert.alert('File too large', `Maximum file size is ${Math.round(MAX_FILE_SIZE / (1024 * 1024))} MB.`);
          return;
        }

        // Calculate SHA-256 using native Android bridge method.
        // The whole file is not loaded into JavaScript memory.
        let sha256 = '';
        try {
          const computed = await transportBridge.computeFileSha256(localPathFromUri(destPath));
          sha256 = isValidSha256(computed) ? computed : '';
        } catch (e) {
          console.warn('[Messaging] SHA-256 calculation failed', e);
          sha256 = '';
        }
        if (!isValidSha256(sha256)) {
          console.warn('[Messaging] Invalid SHA-256 result from native bridge');
          Alert.alert(
            'Checksum failed',
            'Could not verify the selected file. Press Send to retry, or pick the file again.'
          );
        }

        setAttachment({
          uri: destPath,
          filename,
          fileSize,
          mediaType: pickedMediaType,
          mimeType,
          attachmentId,
        });

        // Set transfer state for the transfer protocol.
        applyTransferState({
          transferId,
          attachmentId,
          endpointId: destinationId,
          status: 'pending',
          direction: 'outgoing',
          localPath: destPath,
          filename,
          fileSize,
          mediaType: pickedMediaType,
          mimeType,
          sha256,
          progress: 0,
        });

        // Persist attachment to SQLite for durability
        try {
          await initDb();
          await upsertAttachment({
            attachment_id: attachmentId,
            message_id: '', // Will be set when message is sent
            transfer_id: transferId,
            media_type: pickedMediaType,
            mime_type: mimeType,
            filename,
            file_size: fileSize,
            sha256,
            timestamp: new Date().toISOString(),
            transfer_status: 'pending',
            local_path: destPath,
            endpoint_id: destinationId,
            direction: 'outgoing',
          });
        } catch (e) {
          console.warn('[Messaging] Failed to persist picked attachment', e);
          Alert.alert('Attachment not saved', 'Could not save attachment metadata. Sending may fail.');
        }
      } catch (e) {
        Alert.alert('Error', (e as Error).message || 'Failed to pick media.');
      }
    },
    [destinationId, applyTransferState]
  );

  const handleAttachmentAction = useCallback(
    (action: AttachmentAction) => {
      setAttachMenuOpen(false);
      if (action === 'photos') {
        void pickMedia('photo', 'library');
      } else if (action === 'videos') {
        void pickMedia('video', 'library');
      } else {
        void pickMedia('photo', 'camera');
      }
    },
    [pickMedia]
  );

  const removeAttachment = useCallback(() => {
    setAttachment(null);
    applyTransferState(null);
  }, [applyTransferState]);

  // Subscribe to file transfer events.
  useEffect(() => {
    let mounted = true;
    const sub = transportBridge.onFileTransferEvent(async (event) => {
      if (!mounted) return;
      const payload = event.payload as Record<string, any>;
      const transferId = payload?.transfer_id as string | undefined;
      const endpointId = (payload?.endpoint_id as string | undefined) || (destinationId as string);
      const ts = transferStateRef.current;

      if (event.type === 'fileManifestReceived') {
        const manifest = parseFileTransferManifest(JSON.stringify(payload?.manifest));
        if (manifest) {
          await handleIncomingManifest(manifest, endpointId);
        }
        return;
      }

      if (event.type === 'fileReady') {
        if (transferId) {
          await handleFileReadyControl({ type: 'file_ready', transfer_id: transferId }, endpointId);
        }
        return;
      }

      if (event.type === 'fileReceivedVerified') {
        if (transferId) {
          handleFileVerifiedControl({ type: 'file_received_verified', transfer_id: transferId }, endpointId);
        }
        return;
      }

      if (event.type === 'fileTransferStarted') {
        logStage('FILE_TRANSFER_STARTED', {
          message_id: ts?.messageId,
          transfer_id: transferId,
          endpoint_id: endpointId,
        });
        if (transferId && ts?.transferId === transferId) {
          patchTransferState({ progress: 0 });
        }
        return;
      }

      if (event.type === 'fileTransferProgress') {
        const percentage = typeof payload?.percentage === 'number' ? payload.percentage : 0;
        logStage('FILE_TRANSFER_PROGRESS', {
          message_id: ts?.messageId,
          transfer_id: transferId,
          endpoint_id: endpointId,
          percentage: Math.round(percentage),
        });
        if (transferId && ts?.transferId === transferId) {
          patchTransferState({ progress: percentage });
        }
        return;
      }

      if (event.type === 'fileTransferCompleted') {
        logStage('FILE_TRANSFER_COMPLETED', {
          message_id: ts?.messageId,
          transfer_id: transferId,
          endpoint_id: endpointId,
        });
        const current = transferStateRef.current;
        const isIncoming =
          payload?.direction === 'incoming' ||
          (!!transferId && current?.direction === 'incoming' && current?.transferId === transferId);

        if (isIncoming) {
          // Receiver verification runs on the actual file on disk, then persists
          // and sends FILE_RECEIVED_VERIFIED only if size and SHA-256 match.
          const localPath = typeof payload?.local_path === 'string' ? payload.local_path : '';
          const result = await processIncomingFileCompleted(
            { transferId: transferId || '', endpointId, localPath },
            buildReceiverDeps()
          );
          if (!result.ok) {
            logStage('FILE_TRANSFER_FAILED', {
              message_id: current?.messageId,
              transfer_id: transferId,
              endpoint_id: endpointId,
              reason: result.reason,
            });
            Alert.alert('Transfer failed', result.error || 'File verification failed. Size or SHA-256 mismatch.');
            if (current && current.transferId === transferId) {
              patchTransferState({ status: 'failed' });
            }
            return;
          }
          if (result.duplicate) return;
          if (current && (current.transferId === transferId || current.attachmentId === result.attachment?.attachment_id)) {
            patchTransferState({ status: 'completed', progress: 100 });
          }
          Alert.alert('Transfer complete', 'File received and verified successfully.');
          return;
        }

        if (!current) return;
        if (current.direction === 'incoming') return;
        if (current.transferId === transferId) {
          patchTransferState({ status: 'file_sent' });
        }
        return;
      }

      if (event.type === 'fileTransferFailed') {
        logStage('FILE_TRANSFER_FAILED', {
          message_id: ts?.messageId,
          transfer_id: transferId,
          endpoint_id: endpointId,
          error: typeof payload?.error === 'string' ? payload.error : undefined,
        });
        if (payload?.direction === 'incoming' && transferId) {
          await processIncomingTransferEnded(
            {
              transferId,
              endpointId,
              status: 'failed',
              error: typeof payload?.error === 'string' ? payload.error : undefined,
            },
            buildReceiverDeps()
          );
        }
        const current = transferStateRef.current;
        if (current && current.transferId === transferId) {
          patchTransferState({ status: 'failed' });
          Alert.alert('Transfer failed', payload?.error || 'File transfer failed.');
        }
      }

      if (event.type === 'fileTransferCancelled') {
        if (payload?.direction === 'incoming' && transferId) {
          await processIncomingTransferEnded(
            { transferId, endpointId, status: 'cancelled' },
            buildReceiverDeps()
          );
        }
        const current = transferStateRef.current;
        if (current && current.transferId === transferId) {
          patchTransferState({ status: 'cancelled' });
          setAttachment(null);
        }
      }
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, [
    destinationId,
    localDeviceId,
    handleIncomingManifest,
    handleFileReadyControl,
    handleFileVerifiedControl,
    buildReceiverDeps,
    patchTransferState,
  ]);

  const sendMessage = useCallback(async () => {
    if (isSendingRef.current) {
      logStage('SEND_BUTTON_PRESSED', {
        message_id: transferStateRef.current?.messageId,
        transfer_id: transferStateRef.current?.transferId,
        endpoint_id: destinationId,
        duplicate: true,
      });
      return;
    }
    isSendingRef.current = true;
    setIsSending(true);
    logStage('SEND_BUTTON_PRESSED', {
      message_id: transferStateRef.current?.messageId,
      transfer_id: transferStateRef.current?.transferId,
      endpoint_id: destinationId,
    });
    const text = input.trim();
    try {
      if (!isUsableDestinationId(destinationId)) {
        Alert.alert('No destination', 'Select a nearby device first.');
        return;
      }
      const check = await validateDestination({
        destinationId,
        getConnectedDevices: transportBridge.getConnectedDevices,
      });
      if (!check.ok) {
        if (check.reason === 'disconnected') {
          setDestinationConnected(false);
          Alert.alert('Destination disconnected', 'The selected device is no longer connected. Select a nearby device again.');
        } else {
          Alert.alert('No destination', 'Select a nearby device first.');
        }
        return;
      }

      // Attachment branch: invoked whenever an attachment is selected, even with empty text.
      if (attachment) {
        const pendingTs = transferStateRef.current;
        logStage('ATTACHMENT_DETECTED', {
          message_id: pendingTs?.messageId,
          transfer_id: pendingTs?.transferId,
          endpoint_id: destinationId,
        });
        if (pendingTs?.status && !SENDABLE_TRANSFER_STATUSES.includes(pendingTs.status)) {
          Alert.alert('Transfer in progress', 'An attachment transfer is already in progress.');
          return;
        }

        const transferId = pendingTs?.transferId || generateTransferId();
        const attachmentId = pendingTs?.attachmentId || attachment.attachmentId || transferId;
        const mimeType =
          pendingTs?.mimeType ||
          attachment.mimeType ||
          (attachment.mediaType === 'video' ? 'video/mp4' : 'image/jpeg');
        const localPath = pendingTs?.localPath || attachment.uri;
        const filename = pendingTs?.filename || attachment.filename;
        const fileSize = pendingTs?.fileSize ?? attachment.fileSize;

        // Validate local file exists.
        let fileInfo;
        try {
          fileInfo = await FileSystem.getInfoAsync(localPath);
        } catch (e) {
          console.warn('[Messaging] Failed to check local file', e);
          Alert.alert('Attachment error', 'Could not read the selected file. Please pick it again.');
          return;
        }
        if (!fileInfo.exists) {
          Alert.alert('Attachment missing', 'The selected file is no longer available. Please pick it again.');
          return;
        }
        logStage('LOCAL_FILE_EXISTS', {
          message_id: pendingTs?.messageId,
          transfer_id: transferId,
          endpoint_id: destinationId,
        });

        // Validate or recompute SHA-256. Invalid checksums block sending.
        let sha256 = pendingTs?.sha256 || '';
        if (!isValidSha256(sha256)) {
          try {
            const recomputed = await transportBridge.computeFileSha256(localPathFromUri(localPath));
            sha256 = isValidSha256(recomputed) ? recomputed : '';
          } catch (e) {
            console.warn('[Messaging] SHA-256 calculation failed', e);
            sha256 = '';
          }
        }
        if (!isValidSha256(sha256)) {
          logStage('FILE_TRANSFER_FAILED', {
            message_id: pendingTs?.messageId,
            transfer_id: transferId,
            endpoint_id: destinationId,
            reason: 'invalid_sha256',
          });
          Alert.alert('Invalid attachment', 'The file checksum is missing or invalid. Please pick the file again.');
          return;
        }
        logStage('SHA256_VALIDATED', {
          message_id: pendingTs?.messageId,
          transfer_id: transferId,
          endpoint_id: destinationId,
        });
        logStage('ATTACHMENT_VALIDATED', {
          message_id: pendingTs?.messageId,
          transfer_id: transferId,
          endpoint_id: destinationId,
        });

        const manifestMessageId = generateMessageId();
        const attachmentManifest = generateManifest({
          attachment_id: attachmentId,
          message_id: manifestMessageId,
          transfer_id: transferId,
          media_type: attachment.mediaType,
          mime_type: mimeType,
          filename,
          file_size: fileSize,
          sha256,
          timestamp: new Date().toISOString(),
          sender_id: localDeviceId || 'local-device',
        });
        const manifestEnvelope = buildFileManifestEnvelope({
          manifest: attachmentManifest,
          messageId: manifestMessageId,
          senderId: localDeviceId || 'local-device',
          destinationId,
        });
        logStage('MANIFEST_GENERATED', {
          message_id: manifestMessageId,
          transfer_id: transferId,
          endpoint_id: destinationId,
        });

        // Validate manifest.
        const manifestValidation = validateFileTransferManifest(attachmentManifest);
        if (!manifestValidation.valid) {
          Alert.alert('Invalid manifest', manifestValidation.errors.join('\n'));
          return;
        }

        // Persist attachment metadata.
        try {
          await initDb();
          await upsertAttachment({
            attachment_id: attachmentId,
            message_id: manifestMessageId,
            transfer_id: attachmentManifest.transfer_id,
            media_type: attachment.mediaType,
            mime_type: mimeType,
            filename: attachmentManifest.filename,
            file_size: attachmentManifest.file_size,
            sha256: attachmentManifest.sha256,
            timestamp: attachmentManifest.timestamp,
            transfer_status: 'pending',
            local_path: localPath,
            endpoint_id: destinationId,
            direction: 'outgoing',
          });
        } catch (e) {
          console.warn('[Messaging] Failed to persist outgoing attachment', e);
          Alert.alert('Send failed', 'Failed to persist attachment metadata.');
          return;
        }

        try {
          const now = new Date().toISOString();
          await upsertMessage({
            ...manifestEnvelope,
            status: 'queued',
            direction: 'outgoing',
            created_at: manifestEnvelope.timestamp,
            updated_at: now,
          });
          await recordSeen(manifestEnvelope.message_id, localDeviceId || 'local-device');
          await enqueueOutgoing({
            message_id: manifestEnvelope.message_id,
            next_attempt: now,
            attempts: 0,
            max_attempts: 5,
            backoff_sec: 5,
            status: 'pending',
            created_at: now,
            updated_at: now,
          });
        } catch (e) {
          console.warn('[Messaging] Failed to persist outgoing manifest message', e);
          Alert.alert('Send failed', 'Failed to persist attachment manifest.');
          return;
        }
        logStage('MANIFEST_PERSISTED', {
          message_id: manifestMessageId,
          transfer_id: transferId,
          endpoint_id: destinationId,
        });

        // Store pending transfer synchronously so a fast FILE_READY is matched.
        applyTransferState({
          transferId,
          attachmentId,
          endpointId: destinationId,
          messageId: manifestMessageId,
          status: 'manifest_sent',
          direction: 'outgoing',
          localPath,
          filename,
          fileSize,
          mediaType: attachment.mediaType,
          mimeType,
          sha256,
          progress: 0,
        });

        logStage('MANIFEST_SEND_STARTED', {
          message_id: manifestMessageId,
          transfer_id: transferId,
          endpoint_id: destinationId,
        });
        const manifestResult = await sendToDestination({
          destinationId,
          message: JSON.stringify(manifestEnvelope),
          sendMessage: transportBridge.sendMessage,
          getConnectedDevices: transportBridge.getConnectedDevices,
        });

        if (!manifestResult.ok) {
          logStage('FILE_TRANSFER_FAILED', {
            message_id: manifestMessageId,
            transfer_id: transferId,
            endpoint_id: destinationId,
            reason: manifestResult.reason || 'manifest_send_failed',
            error: manifestResult.error,
          });
          await updateMessageStatus(manifestMessageId, 'failed').catch(() => {});
          applyTransferState({
            transferId,
            attachmentId,
            endpointId: destinationId,
            messageId: manifestMessageId,
            status: 'pending',
            direction: 'outgoing',
            localPath,
            filename,
            fileSize,
            mediaType: attachment.mediaType,
            mimeType,
            sha256,
            progress: 0,
          });
          Alert.alert(
            'Send failed',
            manifestResult.error
              ? `Failed to send file manifest: ${manifestResult.error}`
              : 'Failed to send file manifest.'
          );
          return;
        }
        logStage('MANIFEST_SEND_SUCCESS', {
          message_id: manifestMessageId,
          transfer_id: transferId,
          endpoint_id: destinationId,
        });

        const sentAt = new Date().toISOString();
        await updateMessageStatus(manifestMessageId, 'sent').catch(() => {});
        await enqueueOutgoing({
          message_id: manifestMessageId,
          next_attempt: sentAt,
          attempts: 1,
          max_attempts: 5,
          backoff_sec: 5,
          status: 'completed',
          created_at: manifestEnvelope.timestamp,
          updated_at: sentAt,
        }).catch(() => {});

        setTimeout(() => {
          const current = transferStateRef.current;
          if (current?.status === 'manifest_sent' && current?.transferId === transferId) {
            logStage('FILE_TRANSFER_FAILED', {
              message_id: manifestMessageId,
              transfer_id: transferId,
              endpoint_id: destinationId,
              reason: 'file_ready_timeout',
            });
            Alert.alert('Transfer timeout', 'Receiver did not acknowledge the file manifest in time. Transfer cancelled.');
            applyTransferState({ ...current, status: 'cancelled' });
            setAttachment(null);
          }
        }, 15000);

        setInput('');
        setMessages((prev) => {
          const newBubble = storedMessageToBubble({
            ...manifestEnvelope,
            status: 'sent',
            direction: 'outgoing',
            created_at: manifestEnvelope.timestamp,
            updated_at: sentAt,
          } as StoredMessage, localDeviceId);
          return [...prev, newBubble];
        });
      } else {
        // Plain text message.
        if (!text) return;
        const envelope: MessageEnvelope = {
          message_id: generateMessageId(),
          sender_id: localDeviceId || 'local-device',
          destination_id: destinationId,
          message_type: 'chat_message',
          timestamp: new Date().toISOString(),
          ttl: 8,
          hop_count: 0,
          payload: { text },
          protocol_version: '1.0.0',
        };

        try {
          const now = new Date().toISOString();
          await upsertMessage({
            ...envelope,
            status: 'queued',
            direction: 'outgoing',
            created_at: envelope.timestamp,
            updated_at: now,
          });
          await recordSeen(envelope.message_id, localDeviceId || 'local-device');
          await enqueueOutgoing({
            message_id: envelope.message_id,
            next_attempt: now,
            attempts: 0,
            max_attempts: 5,
            backoff_sec: 5,
            status: 'pending',
            created_at: now,
            updated_at: now,
          });

          const result = await sendToDestination({
            destinationId,
            message: JSON.stringify(envelope),
            sendMessage: transportBridge.sendMessage,
            getConnectedDevices: transportBridge.getConnectedDevices,
          });
          if (!result.ok) {
            await updateMessageStatus(envelope.message_id, 'failed');
            if (result.reason === 'disconnected') {
              setDestinationConnected(false);
              Alert.alert('Destination disconnected', 'The selected device is no longer connected. Select a nearby device again.');
            } else {
              Alert.alert('No destination', 'Select a nearby device first.');
            }
            return;
          }

          await updateMessageStatus(envelope.message_id, 'sent');
          await enqueueOutgoing({
            message_id: envelope.message_id,
            next_attempt: now,
            attempts: 1,
            max_attempts: 5,
            backoff_sec: 5,
            status: 'completed',
            created_at: now,
            updated_at: now,
          });

          setInput('');
          setMessages((prev) => {
            const newBubble = storedMessageToBubble({
              ...envelope,
              status: 'sent',
              direction: 'outgoing',
              created_at: envelope.timestamp,
              updated_at: now,
            } as StoredMessage, localDeviceId);
            return [...prev, newBubble];
          });
        } catch (e) {
          try {
            await updateMessageStatus(envelope.message_id, 'failed');
          } catch {
            // ignore status update failure; the error below is shown to the user
          }
          Alert.alert('Send failed', (e as Error).message || 'Unknown error');
        }
      }
    } catch (e) {
      Alert.alert('Send failed', (e as Error).message || 'Unknown error');
    } finally {
      isSendingRef.current = false;
      setIsSending(false);
    }
  }, [input, destinationId, attachment, localDeviceId, applyTransferState]);

  // Auto-scroll to bottom when message list updates.
  useEffect(() => {
    const handler = setTimeout(() => {
      if (bottomRef.current) {
        bottomRef.current.scrollToEnd ? bottomRef.current.scrollToEnd({ animated: true }) : void 0;
      }
    }, 100);
    return () => clearTimeout(handler);
  }, [messages.length]);

  // Render delivery indicator for outgoing messages.
  const deliveryIndicator = (status: string | undefined) => {
    if (!status) return null;
    const icon = getStatusIcon(status);
    if (!icon) return null;
    const statusMap: Record<string, string> = {
      queued: 'Queued',
      sent: 'Sent',
      delivered: 'Delivered',
      failed: 'Failed',
    };
    const label = statusMap[status] || status;
    return (
      <View style={styles.deliveryContainer}>
        <Text style={styles.deliveryText}>{label}</Text>
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#f0f6f7" />
      <View style={styles.toolbar}>
        {/* Back button (only when there's a destination) */}
        {isUsableDestinationId(destinationId) && (
          <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
            <Image
              source={require('./../../assets/back.png')}
              style={styles.backIcon as any}
            />
          </TouchableOpacity>
        )}

        {/* Contact avatar and name - local initials, no external dependency */}
        <View style={styles.avatarContainer}>
          <View style={styles.avatar}>
            <Text style={styles.avatarInitials}>{getInitials(destinationName)}</Text>
          </View>
          <Text style={styles.avatarName}>{destinationName || 'Device'} </Text>
        </View>

        {/* Connection indicator */}
        <View style={styles.connectionIndicatorContainer}>
          <Text style={styles.connectionIndicatorText}>
            {destinationConnected === true ? 'Connected'
              : destinationConnected === false ? 'Disconnected'
              : 'Connecting'}
          </Text>
        </View>

        {/* Optional menu icon on the right */}
        {isUsableDestinationId(destinationId) && (
          <TouchableOpacity style={styles.menuButton}>
            <Image
              source={require('./../../assets/menu.png')}
              style={styles.menuIcon as any}
            />
          </TouchableOpacity>
        )}
      </View>

      {/* Chat area with date separators */}
      <ScrollView
        style={styles.messagesList}
        contentContainerStyle={styles.messagesContent}
        keyboardShouldPersistTaps="handled"
        ref={bottomRef}
      >
        {/* Render messages with date separators */}
        {messages.map((m, idx) => {
          const prevMessage = idx > 0 ? messages[idx - 1] : null;
          const showSeparator = !prevMessage || !isSameDay(prevMessage.timestamp, m.timestamp);
          const separatorText = showSeparator ? formatDateSeparator(m.timestamp) : '';
          const messageTime = m.time || formatTime24(m.timestamp);

          return (
            <View
              key={m.id}
              style={[styles.messageRow, m.mine ? styles.mineRow : styles.theirsRow]}
            >
              {showSeparator && separatorText.length > 0 && (
                <View style={styles.dateSeparator}>
                  <Text style={styles.dateSeparatorText}>{separatorText}</Text>
                </View>
              )}
              <View style={m.mine ? styles.mineBubble : styles.theirsBubble}>
                <Text style={[styles.bubbleText, m.mine ? styles.mineText : styles.theirsText]}>
                  {m.text}
                </Text>
                <View style={styles.bubbleFooter}>
                  <Text style={styles.bubbleTime}>{messageTime}</Text>
                  {m.mine && deliveryIndicator(m.status)}
                </View>
              </View>
            </View>
          );
        })}
      </ScrollView>

      {/* Attachment preview + menu + composer, pinned to the bottom */}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={0}
      >
        {attachment && (
          <View style={styles.attachmentPreview}>
            {attachment.mediaType === 'photo' ? (
              <Image
                source={{ uri: attachment.uri }}
                style={styles.attachmentThumb}
                resizeMode="cover"
              />
            ) : (
              <View style={[styles.attachmentThumb, styles.videoThumb]}>
                <Text style={styles.videoThumbIcon}>▶</Text>
              </View>
            )}
            <View style={styles.attachmentInfo}>
              <Text style={styles.attachmentName} numberOfLines={1}>
                {attachment.filename}
              </Text>
              <Text style={styles.attachmentSize}>
                {formatFileSize(attachment.fileSize)} · {attachment.mediaType === 'photo' ? 'Photo' : 'Video'}
              </Text>
              {transferState?.status && (
                <Text style={styles.attachmentSize}>
                  Status: {isSending ? 'preparing' : transferState.status}
                  {typeof transferState.progress === 'number' && transferState.progress > 0
                    ? ` · ${Math.round(transferState.progress)}%`
                    : ''}
                </Text>
              )}
            </View>
            <TouchableOpacity
              style={styles.removeAttachment}
              onPress={removeAttachment}
              accessibilityRole="button"
              accessibilityLabel="Remove attachment"
            >
              <Text style={styles.removeAttachmentText}>Remove</Text>
            </TouchableOpacity>
          </View>
        )}

        {attachMenuOpen && (
          <View style={styles.attachmentSheet}>
            {ATTACHMENT_MENU_ITEMS.map((item) => (
              <TouchableOpacity
                key={item.action}
                style={styles.attachmentOption}
                onPress={() => handleAttachmentAction(item.action)}
                accessibilityRole="button"
                accessibilityLabel={item.label}
              >
                <View style={styles.attachmentOptionIcon}>
                  <Text style={styles.attachmentOptionIconText}>{item.icon}</Text>
                </View>
                <Text style={styles.attachmentOptionLabel}>{item.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {/* Composer pinned to bottom */}
        <View style={styles.composer}>
          <TouchableOpacity
            style={styles.attachButton}
            onPress={() => setAttachMenuOpen((open) => !open)}
            accessibilityRole="button"
            accessibilityLabel="Attach photo or video"
          >
            <Text style={styles.attachButtonText}>📎</Text>
          </TouchableOpacity>
          <TextInput
            style={styles.input}
            value={input}
            onChangeText={setInput}
            placeholder="Type a message…"
            multiline
            numberOfLines={3}
          />
          <TouchableOpacity
            style={styles.sendButton}
            onPress={sendMessage}
            disabled={computeSendButtonDisabled({
              isSending,
              destinationId,
              destinationConnected,
              hasAttachment: !!attachment,
              input,
              transferStatus: transferState?.status,
            })}
          >
            {isSending ? (
              <ActivityIndicator size="small" color="#ffffff" />
            ) : (
              <Text style={styles.sendButtonText}>Send</Text>
            )}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
};

const styles = StyleSheet.create({
  /* Container */
  container: { flex: 1, backgroundColor: '#f0f6f7' },

  /* Attachment preview (compact row above composer) */
  attachmentPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderColor: '#e0e7eb',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  attachmentThumb: {
    width: 48,
    height: 48,
    borderRadius: 8,
    backgroundColor: '#e9eef1',
  },
  videoThumb: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#dbe5ea',
  },
  videoThumbIcon: {
    fontSize: 20,
    color: '#087fbf',
  },
  attachmentInfo: {
    flex: 1,
    justifyContent: 'center',
    gap: 2,
  },
  attachmentName: {
    fontSize: 13,
    color: '#1d3557',
    fontWeight: '600',
  },
  attachmentSize: {
    fontSize: 12,
    color: '#6c757d',
  },
  removeAttachment: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#f0f2f3',
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeAttachmentText: {
    color: '#3c4043',
    fontWeight: '600',
    fontSize: 12,
  },

  /* Attachment menu bottom sheet (sits above the composer, does not overlap it) */
  attachmentSheet: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderColor: '#e0e7eb',
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  attachmentOption: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  attachmentOptionIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#e7f3fa',
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachmentOptionIconText: {
    fontSize: 22,
  },
  attachmentOptionLabel: {
    fontSize: 13,
    color: '#1d3557',
    fontWeight: '600',
  },

  /* Compact toolbar (60-70dp tall) */
  toolbar: {
    height: TOOLBAR_HEIGHT,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderColor: '#e0e7eb',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },

  /* Back button */
  backButton: {
    padding: 6,
  },
  backIcon: { width: 20, height: 20 },

  /* Avatar container: circular avatar with local initials (offline) */
  avatarContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    backgroundColor: '#087fbf',
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarInitials: {
    color: '#ffffff',
    fontWeight: 'bold',
    fontSize: 14,
  },
  avatarName: {
    fontSize: 14,
    color: '#0b3d4e',
  },

  /* Connection indicator */
  connectionIndicatorContainer: {
    alignItems: 'flex-end',
  },
  connectionIndicatorText: {
    fontSize: 11,
    color: '#e63946',
  },

  /* Menu button */
  menuButton: {
    padding: 6,
  },
  menuIcon: { width: 20, height: 20 },

  /* Messages list */
  messagesList: { flex: 1 },
  messagesContent: {
    padding: 8,
    gap: 6,
    alignItems: 'stretch',
    justifyContent: 'flex-start',
  },

  /* Message container with optional date separator */
  messageContainer: {
    flexDirection: 'row',
    alignSelf: 'stretch',
    marginBottom: 12,
  },

  /* Date separator ("Today", "Yesterday", etc.) */
  dateSeparator: {
    alignItems: 'center',
    marginBottom: 4,
    paddingHorizontal: 8,
  },
  dateSeparatorText: {
    fontSize: 10,
    color: '#777777',
    textTransform: 'uppercase',
  },

  /* Message bubble row: uses alignSelf per message (flex-end for mine, flex-start for theirs) */
  // No fixed alignItems here; each bubble row sets its own.

  /* Outgoing bubble (right-aligned, light green) */
  mineRow: { alignItems: 'flex-end' },
  theirsRow: { alignItems: 'flex-start' },
  messageRow: {
    width: '100%',
    marginBottom: 12,
  },

  /* Outgoing bubble styling */
  mineBubble: {
    backgroundColor: '#d1e7dd',
    maxWidth: BUBBLE_MAX_WIDTH,
    paddingVertical: BUBBLE_PADDING_V,
    paddingHorizontal: BUBBLE_PADDING_H,
    borderTopRightRadius: BORDER_RADIUS,
    borderTopLeftRadius: BORDER_RADIUS,
    borderBottomRightRadius: BORDER_RADIUS,
    borderBottomLeftRadius: BORDER_RADIUS,
    alignSelf: 'flex-end',
  },

  /* Incoming bubble (left-aligned, white) */
  theirsBubble: {
    backgroundColor: '#ffffff',
    maxWidth: BUBBLE_MAX_WIDTH,
    paddingVertical: BUBBLE_PADDING_V,
    paddingHorizontal: BUBBLE_PADDING_H,
    borderTopRightRadius: BORDER_RADIUS,
    borderTopLeftRadius: BORDER_RADIUS,
    borderBottomRightRadius: BORDER_RADIUS,
    borderBottomLeftRadius: BORDER_RADIUS,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 1,
    alignSelf: 'flex-start',
  },

  /* Bubble text */
  bubbleText: {
    fontSize: 14,
    lineHeight: 20,
    color: '#1d3557',
  },

  /* Text colors for mine/theirs */
  mineText: { color: '#1d3557' },
  theirsText: { color: '#1d3557' },

  /* Delivery indicator (inline) */
  deliveryInline: {
    marginTop: 2,
    alignSelf: 'flex-end',
  },
  deliveryInlineText: {
    fontSize: 10,
    color: '#6c757d',
  },

  /* Delivery container (icon + text) */
  deliveryContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  deliveryText: {
    fontSize: 10,
    color: '#6c757d',
  },

  /* Timestamp text */
  bubbleTime: {
    fontSize: 10,
    color: '#777777',
    marginHorizontal: 4,
    marginBottom: 2,
    alignSelf: "flex-end",
  },

  /* Bubble footer (timestamp + delivery status) */
  bubbleFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    marginTop: 4,
    gap: 4,
  },

  /* Composer at the bottom */
  composer: {
    flexDirection: 'row',
    padding: 8,
    borderTopWidth: 1,
    borderColor: '#e0e7eb',
    backgroundColor: '#ffffff',
    justifyContent: 'flex-end',
    alignItems: 'flex-end',
    gap: 8,
  },

  /* Attach button */
  attachButton: {
    backgroundColor: '#f0f6f7',
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 36,
    height: 36,
    elevation: 1,
  },

  attachButtonText: {
    color: '#1d3557',
    fontWeight: '600',
    fontSize: 18,
  },

  /* Input field */
  input: {
    flex: 1,
    backgroundColor: '#f8f9fa',
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 8,
    color: '#1d3557',
    minHeight: 44,
    textAlignVertical: 'top',
  },

  /* Send button */
  sendButton: {
    backgroundColor: '#087fbf',
    borderRadius: 20,
    paddingHorizontal: 20,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 60,
  },

  /* Send button text */
  sendButtonText: {
    color: '#ffffff',
    fontWeight: '600',
    fontSize: 14,
  },
});