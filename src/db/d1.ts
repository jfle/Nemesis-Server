import type { Database, SqlValue } from './types.js';
import { normalizeParams } from './types.js';

/**
 * Minimal structural types for the Cloudflare D1 binding, so the project does
 * not need `@cloudflare/workers-types` to typecheck on Node.
 */
export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
  success?: boolean;
  meta?: { changes?: number; [key: string]: unknown };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result<unknown>>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatement;
  exec(sql: string): Promise<unknown>;
}

export class D1SqlDatabase implements Database {
  constructor(private readonly d1: D1DatabaseLike) {}

  async query<T = Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []): Promise<T[]> {
    const result = await this.d1.prepare(sql).bind(...normalizeParams(params)).all<T>();
    return result.results ?? [];
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []): Promise<T | null> {
    const row = await this.d1.prepare(sql).bind(...normalizeParams(params)).first<T>();
    return row ?? null;
  }

  async execute(sql: string, params: readonly SqlValue[] = []): Promise<number> {
    const result = await this.d1.prepare(sql).bind(...normalizeParams(params)).run();
    return Number(result.meta?.changes ?? 0);
  }

  async exec(sql: string): Promise<void> {
    await this.d1.exec(sql);
  }

  async close(): Promise<void> {
    // D1 bindings are managed by the runtime; nothing to close.
  }
}
