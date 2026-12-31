/**
 * DisasterMesh — attachment menu actions and picker invocation.
 *
 * Pure helpers so the attachment menu flow can be unit tested without the
 * native image picker. The screen passes the real expo-image-picker module.
 */

export type AttachmentAction = 'photos' | 'videos' | 'camera';
export type AttachmentMediaType = 'photo' | 'video';

export interface AttachmentMenuItem {
  action: AttachmentAction;
  label: string;
  icon: string;
}

/** Ordered options shown in the attachment bottom sheet. */
export const ATTACHMENT_MENU_ITEMS: readonly AttachmentMenuItem[] = [
  { action: 'photos', label: 'Photos', icon: '🖼️' },
  { action: 'videos', label: 'Videos', icon: '🎬' },
  { action: 'camera', label: 'Camera', icon: '📷' },
];

export interface PickedAsset {
  uri: string;
  fileName?: string | null;
  fileSize?: number;
  mimeType?: string;
  type?: 'image' | 'video' | 'livePhoto' | 'pairedVideo';
}

export interface PickerResult {
  canceled: boolean;
  assets?: PickedAsset[] | null;
}

export interface PickerModule {
  launchImageLibraryAsync: (options: any) => Promise<PickerResult>;
  launchCameraAsync?: (options: any) => Promise<PickerResult>;
  requestCameraPermissionsAsync?: () => Promise<{ granted?: boolean }>;
}

export type PickerLaunchOutcome = PickerResult & {
  error?: 'permission' | 'unavailable';
};

const PICKER_OPTIONS: Record<AttachmentAction, Record<string, unknown>> = {
  photos: { mediaTypes: ['images'], allowsEditing: false, quality: 1 },
  videos: { mediaTypes: ['videos'], allowsEditing: false, quality: 1 },
  camera: { mediaTypes: ['images'], allowsEditing: false, quality: 1 },
};

/**
 * Launch the correct Android system picker for a menu action.
 * Never throws for a cancelled pick; returns { canceled: true }.
 */
export async function launchPickerForAction(
  action: AttachmentAction,
  picker: PickerModule
): Promise<PickerLaunchOutcome> {
  if (action === 'photos' || action === 'videos') {
    const result = await picker.launchImageLibraryAsync({ ...PICKER_OPTIONS[action] });
    return result ?? { canceled: true };
  }

  if (action === 'camera') {
    if (typeof picker.launchCameraAsync !== 'function') {
      return { canceled: true, error: 'unavailable' };
    }
    if (typeof picker.requestCameraPermissionsAsync === 'function') {
      const permission = await picker.requestCameraPermissionsAsync();
      if (!permission?.granted) {
        return { canceled: true, error: 'permission' };
      }
    }
    const result = await picker.launchCameraAsync({ ...PICKER_OPTIONS.camera });
    return result ?? { canceled: true };
  }

  return { canceled: true };
}

/** Map a menu action to the attachment media type stored in the UI state. */
export function mediaTypeForAction(action: AttachmentAction): AttachmentMediaType {
  return action === 'videos' ? 'video' : 'photo';
}

/** True when the asset MIME type (if present) matches the requested media type. */
export function isSupportedMediaMime(
  mimeType: string | undefined,
  mediaType: AttachmentMediaType
): boolean {
  if (!mimeType) return true;
  const lower = mimeType.toLowerCase();
  return mediaType === 'photo' ? lower.startsWith('image/') : lower.startsWith('video/');
}

/** Return a canonical MIME type for the selected media. */
export function normalizeMimeType(
  mimeType: string | undefined,
  mediaType: AttachmentMediaType
): string {
  const lower = (mimeType ?? '').trim().toLowerCase();
  if (mediaType === 'photo') {
    if (lower === 'image/jpg') return 'image/jpeg';
    if (lower.startsWith('image/')) return lower;
    return 'image/jpeg';
  }
  if (lower === 'video/mov' || lower === 'video/quicktime') return 'video/quicktime';
  if (lower.startsWith('video/')) return lower;
  return 'video/mp4';
}
