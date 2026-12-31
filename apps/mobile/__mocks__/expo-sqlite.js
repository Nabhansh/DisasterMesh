/**
 * Jest adapter for expo-sqlite.
 *
 * This mock only replaces the native SQLite binding. It uses Node's real
 * SQLite engine (node:sqlite) so production persistence code in
 * src/persistence/index.ts runs its real SQL and real schema on disk.
 *
 * Set DM_TEST_SQLITE_DIR to choose the directory for the database file.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function resolveDbPath(name) {
  const dir =
    process.env.DM_TEST_SQLITE_DIR ||
    path.join(os.tmpdir(), `disastermesh-sqlite-${process.pid}`);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}

async function openDatabaseAsync(name) {
  const db = new DatabaseSync(resolveDbPath(name));
  return {
    async execAsync(sql) {
      db.exec(sql);
    },
    async runAsync(sql, params = []) {
      const stmt = db.prepare(sql);
      const result = stmt.run(...params);
      return {
        changes: Number(result.changes ?? 0),
        lastInsertRowId: Number(result.lastInsertRowid ?? 0),
      };
    },
    async getAllAsync(sql, params = []) {
      const stmt = db.prepare(sql);
      return stmt.all(...params);
    },
    async closeAsync() {
      db.close();
    },
  };
}

module.exports = { openDatabaseAsync, DB_NAME: 'disastermesh.db' };
