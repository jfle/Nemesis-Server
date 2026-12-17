import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogStore, formatLogText, logAccessToken, parseLogTime } from '../src/logs/store.js';
import { registerLogReadRoutes, registerLogRoutes } from '../src/logs/routes.js';
import { logError, logEvent, setLogStore } from '../src/logs/index.js';
import { createTestContext, seedAccount } from './helpers.js';

test('LogStore keeps structured logs, filters, dedupes player entries and prunes after 5 days', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nemesis-logs-'));
  let now = new Date('2026-12-17T10:00:00.000Z');
  const store = new LogStore({ dir, now: () => now });
  await store.init();

  const playerData = { date: Date.parse('2026-12-17T09:59:00Z'), engine: 'media3', step: 'applied', shiftMs: 250 };
  const first = store.append({ source: 'player:Living Room (p1)', category: 'sync', message: 'media3 applied shiftMs=250', data: playerData });
  assert.ok(first);
  assert.equal(first?.category, 'sync');
  assert.ok(first?.id);
  // The same player entry is accepted only once, including after restart.
  assert.equal(store.append({ source: 'player:Living Room (p1)', category: 'sync', message: 'media3 applied shiftMs=250', data: playerData }), null);
  store.append({ source: 'server', category: 'translation', level: 'warn', message: 'Provider failed with Bearer supersecret and sk-abcdefghijklmnop', data: { provider: 'deepseek', apiKey: 'hidden' } });
  store.append({ source: 'server', category: 'stream', level: 'error', message: 'FFmpeg segment unavailable', data: { id: 'tt1', segment: 4 } });
  store.append({ source: 'server', category: 'sync', level: 'error', message: 'Subtitle sync failed', data: { ticket: 't1' } });
  store.append({ source: 'server', category: 'cast', level: 'info', message: 'Casting started', data: { device: 'Living Room TV' } });

  const all = store.query({ since: new Date('2026-12-17T09:00:00Z'), until: new Date('2026-12-17T11:00:00Z') });
  assert.equal(all.total, 5);
  const redacted = all.entries.find(entry => entry.category === 'translation')!;
  assert.equal(redacted.message.includes('supersecret'), false);
  assert.equal(redacted.message.includes('sk-abcdefghijklmnop'), false);
  assert.equal(redacted.data?.apiKey, '<redacted>');

  const sync = store.query({ since: new Date('2026-12-17T09:00:00Z'), categories: ['sync'] });
  assert.equal(sync.total, 2);
  assert.ok(sync.entries.some(entry => entry.source.startsWith('player:') && entry.message.includes('shiftMs=250')));
  assert.equal(store.query({ categories: ['translation'], levels: ['warn'] }).total, 1);
  assert.equal(store.query({ q: 'ffmpeg' }).total, 1);
  assert.equal(store.query({ source: 'living room' }).total, 1);
  assert.equal(store.query({ since: new Date('2026-12-17T09:00:00Z'), categories: ['stream', 'cast'] }).total, 2);
  const limited = store.query({ since: new Date('2026-12-17T09:00:00Z'), limit: 2 });
  assert.equal(limited.entries.length, 2);
  assert.equal(limited.total, 5);
  assert.equal(limited.truncated, true);
  assert.equal(limited.entries[1]!.message, 'Casting started');

  const text = formatLogText(store.query({ since: new Date('2026-12-17T09:00:00Z'), categories: ['sync'] }), { categories: ['sync'] });
  assert.match(text, /# retention: 5 days/);
  assert.match(text, /# categories: sync/);
  assert.match(text, /\[sync\] player:Living Room \(p1\) media3 applied shiftMs=250/);

  // Reloading a new instance still dedupes the persisted player entry.
  const reloaded = new LogStore({ dir, now: () => now });
  await reloaded.init();
  assert.equal(reloaded.append({ source: 'player:Living Room (p1)', category: 'sync', message: 'media3 applied shiftMs=250', data: playerData }), null);

  // Files older than five days are removed on init; entries older than five days are hidden by default queries.
  writeFileSync(join(dir, '2026-12-10.jsonl'), JSON.stringify({ ts: '2026-12-10T00:00:00.000Z', receivedAt: '2026-12-10T00:00:00.000Z', category: 'server', level: 'info', source: 'server', message: 'old' }) + '\n');
  now = new Date('2026-12-17T10:00:00.000Z');
  const pruned = new LogStore({ dir, now: () => now });
  await pruned.init();
  assert.equal(existsSync(join(dir, '2026-12-10.jsonl')), false);
  assert.ok(readdirSync(dir).filter(name => name.endsWith('.jsonl')).length >= 1);
  assert.equal(pruned.query().entries.some(entry => entry.message === 'old'), false);

  assert.deepEqual(parseLogTime('24h', now), new Date('2026-12-16T10:00:00.000Z'));
  assert.deepEqual(parseLogTime('5d', now), new Date('2026-12-12T10:00:00.000Z'));
  assert.deepEqual(parseLogTime('2026-12-16T00:00:00Z', now), new Date('2026-12-16T00:00:00.000Z'));
});

test('global log helpers write through the configured store', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nemesis-logs-global-'));
  const store = new LogStore({ dir });
  await store.init();
  setLogStore(store);
  try {
    logEvent('translation', 'warn', 'live translation fallback', { batch: 30 });
    logError('stream', 'source failed', new Error('boom'), { file: 'index.m3u8' });
    const result = store.query();
    assert.equal(result.total, 2);
    assert.equal(result.entries[1]!.level, 'error');
    assert.equal(result.entries[1]!.data?.error, 'boom');
  } finally {
    setLogStore(null);
  }
});

test('log routes ingest player logs, protect reads and expose the LAN capability text link', async t => {
  const ctx = await createTestContext();
  t.after(() => ctx.close());
  const dir = mkdtempSync(join(tmpdir(), 'nemesis-logs-routes-'));
  const store = new LogStore({ dir });
  await store.init();
  registerLogRoutes(ctx.app, store);
  const token = logAccessToken(dir, 'test_log_token_1234567890');
  registerLogReadRoutes(ctx.app, store, token);
  const account = await seedAccount(ctx.services, ctx.config);
  const now = Date.now();

  assert.equal((await ctx.app.request('/api/logs/player', { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await ctx.app.request('/api/logs')).status, 401);
  assert.equal((await ctx.app.request('/logs?token=wrong-token')).status, 401);
  assert.equal((await ctx.app.request('/logs')).status, 401);

  const payload = {
    player: 'nemesis_0123456789abcdef',
    name: 'Living Room TV',
    version: '6.13.0',
    entries: [
      { category: 'sync', data: { date: now - 3000, engine: 'media3', step: 'automatic check skipped', reason: 'timing known' } },
      { category: 'translation', data: { date: now - 2000, status: 'ready', cues: 120, ms: 4500, local: { attempts: 1 } } },
      { category: 'player', data: { date: now - 1000, event: 'Media3 playback', type: 'IllegalStateException', code: 1001, frames: ['a', 'b'] } },
      { category: 'sync', data: { date: now - 3000, engine: 'media3', step: 'automatic check skipped', reason: 'timing known' } },
    ],
  };
  const ingest = await ctx.app.request('/api/logs/player', {
    method: 'POST', headers: { ...account.headers, 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  assert.equal(ingest.status, 200);
  const ingestResult = await ingest.json() as any;
  assert.equal(ingestResult.accepted, 3);
  assert.equal(ingestResult.duplicates, 1);
  assert.equal(ingestResult.rejected, 0);

  const json = await ctx.app.request('/api/logs?format=json&category=sync', { headers: account.headers });
  assert.equal(json.status, 200);
  const jsonResult = await json.json() as any;
  assert.equal(jsonResult.entries.length, 1);
  assert.equal(jsonResult.entries[0].category, 'sync');
  assert.equal(jsonResult.entries[0].source, 'player:Living Room TV (nemesis_0123456789abcdef)');
  assert.match(jsonResult.entries[0].message, /media3 automatic check skipped/);
  assert.equal(jsonResult.entries[0].data.version, '6.13.0');

  const playerOnly = await ctx.app.request('/api/logs?format=ndjson&category=player', { headers: account.headers });
  assert.equal(playerOnly.status, 200);
  assert.match(await playerOnly.text(), /Media3 playback \(1001\) IllegalStateException/);

  const link = await ctx.app.request(`/logs?token=${token}&category=translation,player`);
  assert.equal(link.status, 200);
  assert.match(link.headers.get('content-type') ?? '', /text\/plain/);
  const linkText = await link.text();
  assert.match(linkText, /# AtlasMedia Server logs/);
  assert.match(linkText, /Translation ready \(cues=120, ms=4500\)/);
  assert.match(linkText, /Media3 playback \(1001\) IllegalStateException/);
  const pathLink = await ctx.app.request(`/logs/${token}?format=json&q=Translation`);
  assert.equal(pathLink.status, 200);
  assert.equal((await pathLink.json() as any).entries.length, 1);
});
