import { appendFileSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const LOG_RETENTION_DAYS = 5;
export const LOG_RETENTION_MS = LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const LOG_CATEGORIES = ['player', 'translation', 'stream', 'sync', 'cast', 'server'] as const;
export type LogCategory = (typeof LOG_CATEGORIES)[number];
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: string;
  receivedAt: string;
  category: LogCategory;
  level: LogLevel;
  source: string;
  message: string;
  data?: Record<string, unknown>;
  id?: string;
}

export interface LogInput {
  ts?: string | number | Date;
  category?: string;
  level?: string;
  source?: string;
  message: string;
  data?: unknown;
  id?: string;
}

export interface LogQuery {
  since?: Date;
  until?: Date;
  categories?: LogCategory[];
  levels?: LogLevel[];
  source?: string;
  q?: string;
  limit?: number;
}

export interface LogQueryResult {
  entries: LogEntry[];
  total: number;
  truncated: boolean;
  since: string;
  until: string;
  retentionDays: number;
}

const MAX_MESSAGE = 4000;
const MAX_DATA = 24000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
const LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);

function toDate(value: string | number | Date | undefined): Date | null {
  if (value === undefined || value === null) return null;
  let date: Date;
  if (value instanceof Date) date = value;
  else if (typeof value === 'number') date = new Date(value < 1e12 ? value * 1000 : value);
  else {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{10,}$/.test(trimmed)) date = new Date(Number(trimmed));
    else date = new Date(trimmed);
  }
  return Number.isFinite(date.getTime()) ? date : null;
}

export function categoryOf(value: unknown): LogCategory {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (raw === 'transmission' || raw === 'streaming' || raw === 'media') return 'stream';
  if ((LOG_CATEGORIES as readonly string[]).includes(raw)) return raw as LogCategory;
  if (raw === 'translat' || raw === 'subtitles' || raw === 'ai') return 'translation';
  if (raw === 'subtitlesync' || raw === 'alignment') return 'sync';
  return 'server';
}

export function levelOf(value: unknown, fallback: LogLevel = 'info'): LogLevel {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (raw === 'warning') return 'warn';
  if (raw === 'fatal' || raw === 'critical' || raw === 'err') return 'error';
  if ((LEVELS as Set<string>).has(raw)) return raw as LogLevel;
  return fallback;
}

function redact(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>')
    .replace(/(api[_-]?key|token|password|secret|authorization)(\s*[=:]\s*)[^\s,&"']+/gi, '$1$2<redacted>')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-<redacted>');
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (typeof value === 'string') return redact(value.length > 4000 ? value.slice(0, 4000) + '…' : value);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 100).map(item => sanitizeValue(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
      out[key] = /^(api[_-]?key|token|access[_-]?token|refresh[_-]?token|password|secret|authorization)$/i.test(key)
        ? '<redacted>'
        : sanitizeValue(item, depth + 1);
    }
    return out;
  }
  return undefined;
}

function sanitizeData(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  const sanitized = sanitizeValue(value);
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) return { value: sanitized };
  const json = JSON.stringify(sanitized);
  if (json.length > MAX_DATA) return { truncated: true, preview: json.slice(0, MAX_DATA) + '…' };
  return sanitized as Record<string, unknown>;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return '{' + Object.keys(obj).sort().map(key => JSON.stringify(key) + ':' + stableStringify(obj[key])).join(',') + '}';
}

export class LogStore {
  readonly retentionMs: number;
  private readonly retentionDays: number;
  private readonly now: () => Date;
  private readonly dir: string;
  private readonly seen = new Set<string>();
  private lastPruneDay = '';

  constructor(options: { dir: string; retentionDays?: number; now?: () => Date }) {
    this.dir = options.dir;
    this.retentionDays = options.retentionDays ?? LOG_RETENTION_DAYS;
    this.retentionMs = this.retentionDays * 24 * 60 * 60 * 1000;
    this.now = options.now ?? (() => new Date());
  }

  get directory(): string {
    return this.dir;
  }

  async init(): Promise<void> {
    mkdirSync(this.dir, { recursive: true });
    this.prune(true);
    for (const file of this.files()) {
      let text = '';
      try { text = readFileSync(join(this.dir, file), 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line) as LogEntry;
          if (entry.id && typeof entry.source === 'string' && entry.source.startsWith('player:')) {
            this.remember(entry.source, entry.id);
          }
        } catch { /* ignore a damaged line */ }
      }
    }
  }

  private files(): string[] {
    try {
      return readdirSync(this.dir).filter(name => DAY_RE.test(name)).sort();
    } catch {
      return [];
    }
  }

  private remember(source: string, id: string): boolean {
    const key = source + '|' + id;
    if (this.seen.has(key)) return false;
    if (this.seen.size >= 250_000) {
      // Keep memory bounded; old keys are unlikely to be re-sent after five days.
      const drop = this.seen.values().next().value;
      if (drop !== undefined) this.seen.delete(drop);
    }
    this.seen.add(key);
    return true;
  }

  private prune(force = false): void {
    const now = this.now();
    const day = now.toISOString().slice(0, 10);
    if (!force && this.lastPruneDay === day) return;
    this.lastPruneDay = day;
    const cutoff = new Date(now.getTime() - this.retentionMs).toISOString().slice(0, 10);
    for (const file of this.files()) {
      const date = file.slice(0, 10);
      if (date < cutoff) {
        try { unlinkSync(join(this.dir, file)); } catch { /* another process may have removed it */ }
      }
    }
  }

  append(input: LogInput): LogEntry | null {
    try {
      const now = this.now();
      this.prune();
      mkdirSync(this.dir, { recursive: true });
      const received = now.toISOString();
      const source = (input.source || 'server').trim().slice(0, 120) || 'server';
      const category = categoryOf(input.category);
      const level = levelOf(input.level, category === 'player' && /error|crash|fail/i.test(input.message) ? 'error' : 'info');
      const data = sanitizeData(input.data);
      const original = toDate(input.ts);
      const ts = original ? original.toISOString() : received;
      let id = input.id && typeof input.id === 'string' ? input.id.slice(0, 120) : '';
      if (!id && source.startsWith('player:')) {
        id = createHash('sha256').update(source).update('\0').update(stableStringify(input.data ?? input.message)).digest('hex').slice(0, 32);
      }
      if (id && !this.remember(source, id)) return null;
      const entry: LogEntry = {
        ts, receivedAt: received, category, level, source,
        message: redact(String(input.message ?? '').slice(0, MAX_MESSAGE)),
        ...(data ? { data } : {}),
        ...(id ? { id } : {}),
      };
      appendFileSync(join(this.dir, `${now.toISOString().slice(0, 10)}.jsonl`), JSON.stringify(entry) + '\n', 'utf8');
      return entry;
    } catch (error) {
      // Logging must never break the caller.
      console.warn('Log store append failed:', error instanceof Error ? error.message : error);
      return null;
    }
  }

  query(options: LogQuery = {}): LogQueryResult {
    const now = this.now();
    const since = options.since ?? new Date(now.getTime() - this.retentionMs);
    const until = options.until ?? now;
    const sinceIso = since.toISOString();
    const untilIso = until.toISOString();
    const categories = options.categories?.length ? new Set(options.categories) : null;
    const levels = options.levels?.length ? new Set(options.levels) : null;
    const source = options.source?.trim().toLowerCase() || '';
    const q = options.q?.trim().toLowerCase() || '';
    const matched: LogEntry[] = [];
    for (const file of this.files()) {
      let text = '';
      try { text = readFileSync(join(this.dir, file), 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let entry: LogEntry;
        try { entry = JSON.parse(line) as LogEntry; } catch { continue; }
        if (!entry || typeof entry.ts !== 'string' || typeof entry.message !== 'string') continue;
        const ts = Date.parse(entry.ts);
        if (!Number.isFinite(ts) || entry.ts < sinceIso || entry.ts > untilIso) continue;
        if (categories && !categories.has(entry.category)) continue;
        if (levels && !levels.has(entry.level)) continue;
        if (source && !entry.source.toLowerCase().includes(source) && !(entry.source.startsWith('player:') && entry.source.toLowerCase().includes(source))) continue;
        if (q) {
          const haystack = (entry.message + ' ' + (entry.data ? JSON.stringify(entry.data) : '')).toLowerCase();
          if (!haystack.includes(q)) continue;
        }
        matched.push(entry);
      }
    }
    matched.sort((a, b) => a.ts.localeCompare(b.ts) || a.receivedAt.localeCompare(b.receivedAt));
    const limit = Math.max(1, Math.min(20000, Math.floor(options.limit ?? 2000)));
    const truncated = matched.length > limit;
    return {
      entries: truncated ? matched.slice(matched.length - limit) : matched,
      total: matched.length,
      truncated,
      since: sinceIso,
      until: untilIso,
      retentionDays: this.retentionDays,
    };
  }
}

export function parseLogTime(value: string | undefined | null, now: Date): Date | null {
  if (value === undefined || value === null) return null;
  const raw = value.trim();
  if (!raw) return null;
  const relative = /^(\d+(?:\.\d+)?)\s*(s|m|h|d|w)?$/i.exec(raw);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = (relative[2] || 's').toLowerCase();
    const multiplier = unit === 'w' ? 7 * 86400 : unit === 'd' ? 86400 : unit === 'h' ? 3600 : unit === 'm' ? 60 : 1;
    return new Date(now.getTime() - amount * multiplier * 1000);
  }
  const parsed = toDate(raw);
  return parsed;
}

export function formatLogText(result: LogQueryResult, filters: { categories?: string[]; levels?: string[]; source?: string; q?: string } = {}): string {
  const lines: string[] = [
    '# AtlasMedia Server logs (plain text, one entry per line)',
    `# generated: ${new Date().toISOString()}`,
    `# retention: ${result.retentionDays} days | range: ${result.since} .. ${result.until}`,
    `# shown: ${result.entries.length} of ${result.total} matched${result.truncated ? ' (truncated to latest entries; use since/until/limit to narrow)' : ''}`,
  ];
  if (filters.categories?.length) lines.push(`# categories: ${filters.categories.join(',')}`);
  if (filters.levels?.length) lines.push(`# levels: ${filters.levels.join(',')}`);
  if (filters.source) lines.push(`# source: ${filters.source}`);
  if (filters.q) lines.push(`# q: ${filters.q}`);
  lines.push('');
  for (const entry of result.entries) {
    const level = entry.level.toUpperCase().padEnd(5);
    const data = entry.data ? ' | ' + JSON.stringify(entry.data) : '';
    lines.push(`${entry.ts} ${level} [${entry.category}] ${entry.source} ${entry.message}${data}`);
  }
  return lines.join('\n') + '\n';
}

export function logAccessToken(dir: string, envToken?: string): string {
  const configured = envToken?.trim();
  if (configured && /^[A-Za-z0-9_-]{16,128}$/.test(configured)) return configured;
  const file = join(dir, 'access_token');
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{16,128}$/.test(existing)) return existing;
  } catch { /* generate below */ }
  const token = randomBytes(24).toString('hex');
  mkdirSync(dir, { recursive: true });
  try { writeFileSync(file, token, { mode: 0o600 }); } catch { /* use for this run */ }
  return token;
}
