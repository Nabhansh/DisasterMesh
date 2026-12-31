/**
 * DisasterMesh — UUID and ID generation regression tests.
 *
 * Verifies that every ID generator uses the Expo Crypto UUID path and that
 * production code does not depend on unsupported global crypto APIs.
 */

import { describe, it, expect } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import * as Crypto from 'expo-crypto';
import {
  generateUUID,
  generateAttachmentId,
  generateTransferId,
  generateMessageId,
  generateDeviceId,
} from '../utils/ids';

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx|js)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('UUID generation', () => {
  it('uses Expo Crypto randomUUID in the React Native environment', () => {
    const before = (Crypto as any).__getCallCount();
    const id = generateUUID();
    expect((Crypto as any).__getCallCount()).toBe(before + 1);
    expect(UUID_V4_RE.test(id)).toBe(true);
  });

  it('generates unique UUIDs', () => {
    const ids = new Set(Array.from({ length: 20 }, () => generateUUID()));
    expect(ids.size).toBe(20);
  });
});

describe('ID generators', () => {
  it('generates unique attachment IDs', () => {
    const a = generateAttachmentId();
    const b = generateAttachmentId();
    expect(UUID_V4_RE.test(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('generates unique transfer IDs', () => {
    const a = generateTransferId();
    const b = generateTransferId();
    expect(a).toMatch(/^transfer-/);
    expect(UUID_V4_RE.test(a.slice('transfer-'.length))).toBe(true);
    expect(a).not.toBe(b);
  });

  it('generates unique message IDs', () => {
    const a = generateMessageId();
    const b = generateMessageId();
    expect(a).toMatch(/^dm-/);
    expect(UUID_V4_RE.test(a.slice('dm-'.length))).toBe(true);
    expect(a).not.toBe(b);
  });

  it('generates unique device IDs', () => {
    const a = generateDeviceId();
    const b = generateDeviceId();
    expect(a).toMatch(/^device-/);
    expect(UUID_V4_RE.test(a.slice('device-'.length))).toBe(true);
    expect(a).not.toBe(b);
  });
});

describe('media selection ID generation', () => {
  it('generates a valid attachment and transfer ID for photo selection', () => {
    const attachmentId = generateAttachmentId();
    const transferId = generateTransferId();
    expect(UUID_V4_RE.test(attachmentId)).toBe(true);
    expect(UUID_V4_RE.test(transferId.replace(/^transfer-/, ''))).toBe(true);
  });

  it('generates a valid attachment and transfer ID for video selection', () => {
    const attachmentId = generateAttachmentId();
    const transferId = generateTransferId();
    expect(UUID_V4_RE.test(attachmentId)).toBe(true);
    expect(UUID_V4_RE.test(transferId.replace(/^transfer-/, ''))).toBe(true);
    expect(attachmentId).not.toBe(generateAttachmentId());
    expect(transferId).not.toBe(generateTransferId());
  });
});

describe('runtime crypto dependency audit', () => {
  it('does not use uuid or unsupported global crypto APIs in production code', () => {
    const root = path.resolve(__dirname, '../..');
    const files = [
      ...listSourceFiles(path.join(root, 'src')),
      path.join(root, 'App.tsx'),
      path.join(root, 'index.js'),
    ];
    const forbidden = [
      /from\s+['"]uuid['"]/,
      /require\(\s*['"]uuid['"]\s*\)/,
      /getRandomValues/,
      /globalThis\.crypto/,
      /\bcrypto\.randomUUID/,
      /Math\.random/,
    ];
    const offenders: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const re of forbidden) {
        if (re.test(content)) {
          offenders.push(`${path.relative(root, file)} matches ${re}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('uses expo-crypto and has no uuid package dependency', () => {
    const root = path.resolve(__dirname, '../..');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(pkg.dependencies['expo-crypto']).toBeDefined();
    expect(pkg.dependencies['uuid']).toBeUndefined();
    expect(pkg.devDependencies?.['@types/uuid']).toBeUndefined();
  });

  it('keeps pickMedia wired to the shared ID generators', () => {
    const root = path.resolve(__dirname, '../..');
    const source = fs.readFileSync(
      path.join(root, 'src/screens/MessagingScreen.tsx'),
      'utf8'
    );
    expect(source).toMatch(/generateAttachmentId\(\)/);
    expect(source).toMatch(/generateTransferId\(\)/);
    expect(source).toMatch(/generateMessageId\(\)/);
  });
});
