import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from './types.js';
import { nowIso } from '../util/time.js';

export interface Migration {
  id: string;
  sql: string;
}

export function loadMigrations(directory: string): Migration[] {
  const files = readdirSync(directory)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  return files.map((file) => ({ id: file, sql: readFileSync(join(directory, file), 'utf8') }));
}

/**
 * Applies pending SQL migrations and records them in `schema_migrations`.
 * Statements are executed one file at a time; SQLite DDL is transactional per
 * statement, which is enough for this schema.
 */
export async function applyMigrations(db: Database, migrations: Migration[]): Promise<string[]> {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);');
  const applied = new Set(
    (await db.query<{ id: string }>('SELECT id FROM schema_migrations')).map((row) => row.id),
  );

  const ran: string[] = [];
  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    await db.exec(migration.sql);
    await db.execute('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', [migration.id, nowIso()]);
    ran.push(migration.id);
  }
  return ran;
}

export async function migrate(db: Database, directory: string): Promise<string[]> {
  return applyMigrations(db, loadMigrations(directory));
}
