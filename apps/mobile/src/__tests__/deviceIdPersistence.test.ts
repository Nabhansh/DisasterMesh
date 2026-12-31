/**
 * DisasterMesh — persistent device ID tests.
 *
 * Verifies that the device ID is generated once, stored in SQLite, and reused
 * on later starts without being regenerated.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { closeDb, initDb, getLocalDeviceId } from '../persistence';

const mockRows: Array<{ device_id: string; device_name?: string; platform?: string }> = [];
const mockDb = {
  execAsync: jest.fn(async (_sql: string) => {}),
  getAllAsync: jest.fn(async (sql: string) => {
    if (sql.includes('PRAGMA table_info')) return [];
    if (sql.includes('FROM devices')) return mockRows.slice(0, 1);
    return [];
  }),
  runAsync: jest.fn(async (sql: string, params: any[]) => {
    if (sql.includes('INSERT INTO devices')) {
      mockRows.push({
        device_id: params[0],
        device_name: params[1],
        platform: params[2],
      });
    }
  }),
  closeAsync: jest.fn(async () => {}),
};

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(async () => mockDb),
}));

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function freshDb() {
  await closeDb();
  await initDb();
}

describe('getLocalDeviceId persistence', () => {
  beforeEach(async () => {
    mockRows.length = 0;
    jest.clearAllMocks();
    await freshDb();
  });

  it('creates, persists, and reuses a device ID across calls', async () => {
    const first = await getLocalDeviceId();
    const second = await getLocalDeviceId();

    expect(first).toBe(second);
    expect(first).toMatch(/^device-/);
    expect(UUID_V4_RE.test(first.slice('device-'.length))).toBe(true);
    expect(mockRows).toHaveLength(1);
    expect(mockDb.runAsync).toHaveBeenCalledTimes(1);
  });

  it('keeps an existing stored device ID unchanged', async () => {
    mockRows.push({ device_id: 'device-EXISTING-ID', device_name: 'device-EXISTING-ID' });
    const id = await getLocalDeviceId();

    expect(id).toBe('device-EXISTING-ID');
    expect(mockDb.runAsync).not.toHaveBeenCalled();
  });
});
