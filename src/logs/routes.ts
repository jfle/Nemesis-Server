import { timingSafeEqual } from 'node:crypto';
import type { App, AppContext } from '../http/context.js';
import { authOf } from '../http/context.js';
import { readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import { forbidden } from '../util/errors.js';
import { formatLogText, parseLogTime, categoryOf, levelOf, type LogCategory, type LogQuery, type LogStore } from './store.js';

function queryOptions(query: (name: string) => string | undefined, store: LogStore, now: Date): LogQuery {
  const sinceRaw = query('since') ?? query('from');
  const untilRaw = query('until') ?? query('to');
  const since = parseLogTime(sinceRaw, now) ?? new Date(now.getTime() - store.retentionMs);
  const until = parseLogTime(untilRaw, now) ?? now;
  const categories = (query('category') ?? query('categories') ?? '')
    .split(',').map(value => value.trim()).filter(Boolean)
    .map(value => categoryOf(value))
    .filter((value, index, all) => all.indexOf(value) === index);
  const levels = (query('level') ?? query('levels') ?? '')
    .split(',').map(value => value.trim()).filter(Boolean)
    .map(value => levelOf(value, 'info'))
    .filter((value, index, all) => all.indexOf(value) === index);
  const limitRaw = Number(query('limit'));
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined;
  const source = query('source')?.trim();
  const q = query('q')?.trim();
  return {
    since, until,
    ...(categories.length ? { categories } : {}),
    ...(levels.length ? { levels } : {}),
    ...(source ? { source } : {}),
    ...(q ? { q } : {}),
    ...(limit ? { limit } : {}),
  };
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function describePlayerEntry(category: LogCategory, raw: Record<string, unknown>, data: Record<string, unknown>): string {
  if (typeof raw.message === 'string' && raw.message.trim()) return raw.message.trim();
  const d = data;
  if (category === 'sync') {
    const engine = typeof d.engine === 'string' ? d.engine : 'sync';
    const step = typeof d.step === 'string' ? d.step : 'step';
    const extras = Object.entries(d)
      .filter(([key]) => !['date', 'version', 'engine', 'step'].includes(key))
      .map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`)
      .join(' ');
    return `${engine} ${step}${extras ? ' ' + extras : ''}`;
  }
  if (category === 'translation') {
    const status = typeof d.status === 'string' ? d.status : 'run';
    const cues = typeof d.cues === 'number' ? d.cues : '?';
    const ms = typeof d.ms === 'number' ? d.ms : '?';
    return `Translation ${status} (cues=${cues}, ms=${ms})`;
  }
  if (category === 'player') {
    const event = typeof d.event === 'string' ? d.event : 'Player error';
    const code = typeof d.code === 'number' ? ` (${d.code})` : '';
    const type = typeof d.type === 'string' ? ` ${d.type}` : '';
    return `${event}${code}${type}`;
  }
  return JSON.stringify(d).slice(0, 300);
}

/** Player log ingest and authenticated log read routes (available on LAN and remote listeners). */
export function registerLogRoutes(app: App, store: LogStore): void {
  app.post('/api/logs/player', requireAuth(), async c => {
    const auth = authOf(c);
    const body = await readJsonBody(c, 4 * 1024 * 1024);
    const entries = Array.isArray(body.entries) ? body.entries : null;
    if (!entries) return c.json({ error: { message: 'entries must be an array.' } }, 400);
    if (entries.length > 2500) return c.json({ error: { message: 'Too many log entries in one upload (max 2500).' } }, 400);
    const playerId = typeof body.player === 'string' && body.player.trim() ? body.player.trim().slice(0, 80) : auth.sessionId;
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : '';
    const source = `player:${name ? name + ' (' + playerId + ')' : playerId}`;
    const version = typeof body.version === 'string' ? body.version.trim().slice(0, 40) : '';
    let accepted = 0;
    let duplicates = 0;
    let rejected = 0;
    for (const raw of entries) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { rejected++; continue; }
      const item = raw as Record<string, unknown>;
      const category = categoryOf(item.category ?? item.type ?? 'player');
      const rawData = item.data && typeof item.data === 'object' && !Array.isArray(item.data) ? item.data as Record<string, unknown> : item;
      const data: Record<string, unknown> = { ...rawData };
      if (version && !data.version) data.version = version;
      const message = describePlayerEntry(category, item, rawData);
      const level = levelOf(item.level, category === 'player' ? 'error' : 'info');
      const result = store.append({
        category,
        level,
        source,
        message,
        data,
        ts: (item.ts ?? item.date ?? rawData.date) as string | number | undefined,
        ...(typeof item.id === 'string' && item.id ? { id: item.id } : {}),
      });
      if (result) accepted++; else duplicates++;
    }
    return c.json({ accepted, duplicates, rejected });
  });

  app.get('/api/logs', requireAuth(), c => {
    if (authOf(c).role !== 'owner') throw forbidden('Only the profile owner can read server logs.');
    return renderLogs(c, store, c.req.query());
  });
}

function renderLogs(c: AppContext, store: LogStore, query: Record<string, string | undefined>) {
  const now = new Date();
  const options = queryOptions(name => query[name], store, now);
  const result = store.query(options);
  const format = (query.format ?? 'text').toLowerCase();
  c.header('Cache-Control', 'private, no-store');
  if (format === 'json') {
    return c.json({ ...result, filters: { categories: options.categories, levels: options.levels, source: options.source, q: options.q } });
  }
  if (format === 'ndjson' || format === 'jsonl') {
    c.header('Content-Type', 'application/x-ndjson; charset=utf-8');
    return c.body(result.entries.map(entry => JSON.stringify(entry)).join('\n') + (result.entries.length ? '\n' : ''), 200);
  }
  c.header('Content-Type', 'text/plain; charset=utf-8');
  return c.body(formatLogText(result, options), 200);
}

/** LAN-only capability link for AI/curl: /logs?token=... or /logs/<token>. */
export function registerLogReadRoutes(app: App, store: LogStore, token: string): void {
  const handler = (provided: string | undefined, query: Record<string, string | undefined>, c: AppContext) => {
    if (!provided || !safeEqual(provided, token)) {
      c.header('Content-Type', 'text/plain; charset=utf-8');
      return c.body('AtlasMedia logs: missing or invalid token. Use /logs?token=<access_token>.\n', 401);
    }
    return renderLogs(c, store, query);
  };
  app.get('/logs', c => handler(c.req.query('token'), c.req.query(), c));
  app.get('/logs/:token', c => handler(c.req.param('token'), c.req.query(), c));
}
