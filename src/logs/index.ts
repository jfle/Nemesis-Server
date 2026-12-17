import type { LogStore, LogLevel } from './store.js';

let current: LogStore | null = null;

export function setLogStore(store: LogStore | null): void {
  current = store;
}

export function getLogStore(): LogStore | null {
  return current;
}

/** Writes one server event to the persistent log store (no-op when logging is not configured). */
export function logEvent(
  category: string,
  level: LogLevel,
  message: string,
  data?: Record<string, unknown>,
  source = 'server',
): void {
  try {
    current?.append({ category, level, message, source, ...(data ? { data } : {}) });
  } catch {
    // Logging must never break the server.
  }
}

export function logError(
  category: string,
  message: string,
  error?: unknown,
  data?: Record<string, unknown>,
  source = 'server',
): void {
  const detail: Record<string, unknown> = { ...(data ?? {}) };
  if (error instanceof Error) {
    detail.error = error.message;
    if (error.name) detail.errorType = error.name;
    if (error.stack) detail.stack = error.stack.split('\n').slice(0, 8).join('\n');
  } else if (error !== undefined && error !== null) {
    detail.error = String(error);
  }
  logEvent(category, 'error', message, Object.keys(detail).length ? detail : undefined, source);
}
