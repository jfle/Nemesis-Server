import { DatabaseSync } from 'node:sqlite';
import type { Database, SqlValue } from './types.js';
import { normalizeParams } from './types.js';

export interface SqliteDatabaseOptions {
  /** Path to the SQLite file, or `:memory:` for tests. */
  filename?: string;
  /** Disable WAL and synchronous tuning (used for in-memory databases). */
  memory?: boolean;
}

/**
 * Node adapter backed by the built-in `node:sqlite` module (Node >= 22.5).
 * No native build step, which keeps the Orange Pi image small.
 */
export class SqliteDatabase implements Database {
  private readonly db: DatabaseSync;

  constructor(options: SqliteDatabaseOptions = {}) {
    const filename = options.filename ?? ':memory:';
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    if (!options.memory && filename !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []): Promise<T[]> {
    const statement = this.db.prepare(sql);
    return statement.all(...normalizeParams(params)) as T[];
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []): Promise<T | null> {
    const statement = this.db.prepare(sql);
    const row = statement.get(...normalizeParams(params));
    return (row as T | undefined) ?? null;
  }

  async execute(sql: string, params: readonly SqlValue[] = []): Promise<number> {
    const statement = this.db.prepare(sql);
    const result = statement.run(...normalizeParams(params));
    return Number(result.changes);
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
