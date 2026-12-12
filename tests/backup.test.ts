import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDatabase } from '../src/db/sqlite.js';
import { applyMigrations, loadMigrations } from '../src/db/migrate.js';
import { createBackup, integrityCheck, restoreBackup } from '../src/scripts/backup.js';
import { migrationsDir } from './helpers.js';

async function makeDatabase(dir: string): Promise<string> {
  const dbPath = join(dir, 'nemesis.db');
  const db = new SqliteDatabase({ filename: dbPath });
  try {
    await applyMigrations(db, loadMigrations(migrationsDir));
    await db.execute(
      `INSERT INTO profiles (id, name, avatar, is_default, created_at, updated_at)
       VALUES ('prf_backup', 'Main', NULL, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    );
  } finally {
    await db.close();
  }
  return dbPath;
}

test('a backup is a consistent, standalone copy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nemesis-backup-'));
  try {
    const dbPath = await makeDatabase(dir);

    const result = createBackup({ dbPath, keep: 5 });
    assert.ok(existsSync(result.file));
    assert.ok(result.bytes > 0);
    assert.equal(integrityCheck(result.file), 'ok');
    assert.deepEqual(result.pruned, []);

    // The backup must not depend on the source's -wal/-shm files.
    assert.equal(existsSync(`${result.file}-wal`), false);
    assert.equal(existsSync(`${result.file}-shm`), false);

    const copy = new SqliteDatabase({ filename: result.file });
    try {
      const row = await copy.queryOne<{ id: string; name: string }>('SELECT id, name FROM profiles WHERE id = ?', [
        'prf_backup',
      ]);
      assert.equal(row?.name, 'Main');
    } finally {
      await copy.close();
    }

    assert.throws(() => createBackup({ dbPath: join(dir, 'missing.db') }), /Database not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('old backups are pruned but the newest are kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nemesis-backup-'));
  try {
    const dbPath = await makeDatabase(dir);
    const backupDir = join(dir, 'backups');

    const stamps = [new Date('2026-01-01T00:00:00Z'), new Date('2026-01-02T00:00:00Z'), new Date('2026-01-03T00:00:00Z')];
    const created = stamps.map((now) => createBackup({ dbPath, dir: backupDir, keep: 2, now }).file);

    const remaining = readdirSync(backupDir).sort();
    assert.equal(remaining.length, 2);
    assert.ok(!remaining.includes(created[0]!.split('/').pop()!));
    assert.ok(remaining.includes(created[2]!.split('/').pop()!));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restore replaces the database and keeps a safety copy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nemesis-backup-'));
  try {
    const dbPath = await makeDatabase(dir);
    const backup = createBackup({ dbPath, now: new Date('2026-02-01T00:00:00Z') });

    // Simulate damage after the backup was taken.
    const live = new SqliteDatabase({ filename: dbPath });
    try {
      await live.execute('DELETE FROM profiles');
    } finally {
      await live.close();
    }

    const restored = restoreBackup({
      dbPath,
      backupFile: backup.file,
      force: true,
      now: new Date('2026-02-02T00:00:00Z'),
    });
    assert.equal(restored.restoredFrom, backup.file);
    assert.ok(restored.safetyCopy);
    assert.ok(existsSync(restored.safetyCopy!));
    assert.equal(integrityCheck(dbPath), 'ok');

    const check = new SqliteDatabase({ filename: dbPath });
    try {
      const rows = await check.query<{ id: string }>('SELECT id FROM profiles');
      assert.equal(rows.length, 1);
    } finally {
      await check.close();
    }

    // The safety copy holds the damaged state, not the backup.
    const safety = new SqliteDatabase({ filename: restored.safetyCopy! });
    try {
      const rows = await safety.query<{ id: string }>('SELECT id FROM profiles');
      assert.equal(rows.length, 0);
    } finally {
      await safety.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restore refuses to overwrite without force', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nemesis-backup-'));
  try {
    const dbPath = await makeDatabase(dir);
    const backup = createBackup({ dbPath });

    assert.throws(
      () => restoreBackup({ dbPath, backupFile: backup.file, force: false }),
      /without --force/,
    );

    // Still the original database.
    const check = new SqliteDatabase({ filename: dbPath });
    try {
      const rows = await check.query('SELECT id FROM profiles');
      assert.equal(rows.length, 1);
    } finally {
      await check.close();
    }

    assert.throws(
      () => restoreBackup({ dbPath, backupFile: join(dir, 'nope.db'), force: true }),
      /Backup not found/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
