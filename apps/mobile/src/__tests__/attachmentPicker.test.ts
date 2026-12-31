/**
 * DisasterMesh — attachment menu and picker invocation tests.
 */

import { describe, it, expect } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import {
  ATTACHMENT_MENU_ITEMS,
  launchPickerForAction,
  mediaTypeForAction,
  isSupportedMediaMime,
  normalizeMimeType,
  type PickerModule,
  type PickerResult,
} from '../messaging/attachmentActions';

describe('attachment menu model', () => {
  it('lists Photos, Videos and Camera with labels and icons', () => {
    expect(ATTACHMENT_MENU_ITEMS.map((item) => item.action)).toEqual(['photos', 'videos', 'camera']);
    expect(ATTACHMENT_MENU_ITEMS.map((item) => item.label)).toEqual(['Photos', 'Videos', 'Camera']);
    for (const item of ATTACHMENT_MENU_ITEMS) {
      expect(item.icon.length).toBeGreaterThan(0);
    }
  });
});

describe('launchPickerForAction', () => {
  it('Photos opens the system library picker for images', async () => {
    const calls: any[] = [];
    const picker: PickerModule = {
      launchImageLibraryAsync: async (options: any): Promise<PickerResult> => {
        calls.push(options);
        return {
          canceled: false,
          assets: [{ uri: 'content://media/1', fileName: 'a.jpg', fileSize: 100, mimeType: 'image/jpeg' }],
        };
      },
    };
    const result = await launchPickerForAction('photos', picker);
    expect(calls).toHaveLength(1);
    expect(calls[0].mediaTypes).toEqual(['images']);
    expect(calls[0].allowsEditing).toBe(false);
    expect(result.canceled).toBe(false);
    expect(result.assets?.[0].uri).toBe('content://media/1');
  });

  it('Videos opens the system library picker for videos', async () => {
    const calls: any[] = [];
    const picker: PickerModule = {
      launchImageLibraryAsync: async (options: any): Promise<PickerResult> => {
        calls.push(options);
        return { canceled: true, assets: null };
      },
    };
    const result = await launchPickerForAction('videos', picker);
    expect(calls).toHaveLength(1);
    expect(calls[0].mediaTypes).toEqual(['videos']);
    expect(result.canceled).toBe(true);
  });

  it('Cancelling selection resolves without an error', async () => {
    const picker: PickerModule = {
      launchImageLibraryAsync: async (): Promise<PickerResult> => ({ canceled: true, assets: null }),
    };
    await expect(launchPickerForAction('photos', picker)).resolves.toMatchObject({ canceled: true });
  });

  it('Camera requests permission and then launches the camera', async () => {
    let permissionCalls = 0;
    const cameraCalls: any[] = [];
    let libraryCalls = 0;
    const picker: PickerModule = {
      launchImageLibraryAsync: async (): Promise<PickerResult> => {
        libraryCalls += 1;
        return { canceled: true, assets: null };
      },
      requestCameraPermissionsAsync: async () => {
        permissionCalls += 1;
        return { granted: true };
      },
      launchCameraAsync: async (options: any): Promise<PickerResult> => {
        cameraCalls.push(options);
        return { canceled: false, assets: [{ uri: 'content://media/2', mimeType: 'image/jpeg' }] };
      },
    };
    const result = await launchPickerForAction('camera', picker);
    expect(permissionCalls).toBe(1);
    expect(cameraCalls).toHaveLength(1);
    expect(libraryCalls).toBe(0);
    expect(result.canceled).toBe(false);
  });

  it('Camera stops when permission is denied', async () => {
    let cameraCalls = 0;
    const picker: PickerModule = {
      launchImageLibraryAsync: async (): Promise<PickerResult> => ({ canceled: true, assets: null }),
      requestCameraPermissionsAsync: async () => ({ granted: false }),
      launchCameraAsync: async (): Promise<PickerResult> => {
        cameraCalls += 1;
        return { canceled: true, assets: null };
      },
    };
    const result = await launchPickerForAction('camera', picker);
    expect(cameraCalls).toBe(0);
    expect(result.error).toBe('permission');
  });
});

describe('attachment media helpers', () => {
  it('maps actions to media types', () => {
    expect(mediaTypeForAction('photos')).toBe('photo');
    expect(mediaTypeForAction('camera')).toBe('photo');
    expect(mediaTypeForAction('videos')).toBe('video');
  });

  it('validates media MIME category', () => {
    expect(isSupportedMediaMime('image/png', 'photo')).toBe(true);
    expect(isSupportedMediaMime('video/mp4', 'video')).toBe(true);
    expect(isSupportedMediaMime('video/mp4', 'photo')).toBe(false);
    expect(isSupportedMediaMime(undefined, 'photo')).toBe(true);
  });

  it('normalizes MIME types', () => {
    expect(normalizeMimeType('image/jpg', 'photo')).toBe('image/jpeg');
    expect(normalizeMimeType(undefined, 'photo')).toBe('image/jpeg');
    expect(normalizeMimeType('video/quicktime', 'video')).toBe('video/quicktime');
    expect(normalizeMimeType(undefined, 'video')).toBe('video/mp4');
  });
});

describe('MessagingScreen attachment wiring', () => {
  const source = fs.readFileSync(
    path.join(path.resolve(__dirname, '../..'), 'src/screens/MessagingScreen.tsx'),
    'utf8'
  );

  it('uses an attachment menu with labelled options and a paperclip toggle', () => {
    expect(source).toContain('ATTACHMENT_MENU_ITEMS.map');
    expect(source).toContain('setAttachMenuOpen');
    expect(source).toContain('accessibilityLabel={item.label}');
    expect(source).not.toMatch(/attachButtonText[^]*?>\s*[+V]\s*</);
  });

  it('invokes the picker through launchPickerForAction with expo-image-picker', () => {
    expect(source).toMatch(/launchPickerForAction\(action,\s*ImagePicker\)/);
  });

  it('does not render an attachment preview until a file is selected', () => {
    expect(source).toContain('{attachment && (');
    expect(source).toContain("attachment.mediaType === 'photo'");
  });
});
