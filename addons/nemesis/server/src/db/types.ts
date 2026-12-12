/**
 * Tiny database abstraction with two implementations:
 *  - `SqliteDatabase`  (node:sqlite, Orange Pi / Docker)
 *  - `D1SqlDatabase`   (Cloudflare D1)
 *
 * Only positional `?` parameters are used so the same SQL runs on both.
 * Booleans are normalized to 0/1 by the adapters.
 */

export type SqlValue = string | number | bigint | null | boolean | Uint8Array;

export interface Database {
  /** Returns all rows. */
  query<T = Record<string, unknown>>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  /** Returns the first row or null. */
  queryOne<T = Record<string, unknown>>(sql: string, params?: readonly SqlValue[]): Promise<T | null>;
  /** Runs a statement and returns the number of affected rows. */
  execute(sql: string, params?: readonly SqlValue[]): Promise<number>;
  /** Runs one or more statements without parameters (migrations, PRAGMAs). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export function normalizeParam(value: SqlValue): string | number | bigint | null | Uint8Array {
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

export function normalizeParams(params: readonly SqlValue[] | undefined): Array<string | number | bigint | null | Uint8Array> {
  return (params ?? []).map(normalizeParam);
}

/** Parses a JSON column defensively; returns null when the value is not valid JSON. */
export function parseJsonColumn<T>(value: unknown): T | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}
