/**
 * DisasterMesh — single source of ID generation.
 *
 * Uses Expo Crypto's native randomUUID() so the React Native runtime never
 * depends on unsupported global crypto APIs.
 */

import * as Crypto from 'expo-crypto';

/** Generate a cryptographically secure RFC 4122 version 4 UUID. */
export function generateUUID(): string {
  return Crypto.randomUUID();
}

/** Generate a unique attachment ID. */
export function generateAttachmentId(): string {
  return generateUUID();
}

/** Generate a unique transfer ID. */
export function generateTransferId(): string {
  return `transfer-${generateUUID()}`;
}

/** Generate a unique message ID. */
export function generateMessageId(): string {
  return `dm-${generateUUID()}`;
}

/** Generate a unique, persistent device ID. */
export function generateDeviceId(): string {
  return `device-${generateUUID()}`;
}
