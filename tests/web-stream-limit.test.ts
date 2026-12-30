import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Hono } from 'hono';
import type { AppEnv } from '../src/http/context.js';
import { aboveHd, castableEntry, prepareCastStream, registerStreams } from '../src/entries/streams.js';

const file = (filename: string, name = '⚡ [RD+]') => ({ url: `https://cdn.example/${encodeURIComponent(filename)}`, name, behaviorHints: { filename } });

function setup(t: TestContext, streams: unknown[]) {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.AIOSTREAMS_URL = 'https://example.org/stremio/a/b/manifest.json';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ streams }));
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('services', {
      auth: { authenticate: async () => ({ profileId: 'p' }) },
      metadata: { details: async () => ({ externalIds: { imdb: 'tt123' } }) },
    } as any);
    await next();
  });
  registerStreams(app);
  return async (query = '') => (await app.request('/api/web/play/discover-movie-1' + query, {
    method: 'POST', headers: { authorization: 'Bearer x', 'content-type': 'application/json' }, body: '{}',
  })).json().then((body: any) => ({ body, app }));
}

test('stream labels above 1080p are recognised, and an explicit HD file name wins', () => {
  for (const x of ['Film.2160p.WEB.mkv', 'Film 4K HDR', 'Film.UHD.BluRay.mkv', 'Film.1440p.mkv', 'Film_2160p_x265']) assert.ok(aboveHd(x), x);
  for (const x of ['Film.1080p.mkv', 'Film.UHD.BluRay.1080p.mkv', 'Film.4K.Remaster.1080p.mkv', 'Film.720p.mkv', 'Film.mkv', '']) assert.ok(!aboveHd(x), x);
  assert.ok(!aboveHd('Film.1080p.mkv', '4K'));
  assert.ok(aboveHd('Film.mkv', '4K'));
});

test('the web player may use larger streams, after the 1080p ones', async t => {
  const play = setup(t, [file('Film.2160p.mkv'), file('Film.1080p.mkv')]);
  assert.equal((await play()).body.sources.length, 2);
  const only = setup(t, [file('Film.2160p.mkv')]);
  assert.equal((await only()).body.sources.length, 1);
  assert.equal((await only('?availability=1')).body.instant, true);
});

test('casting a title refuses one that has only larger streams', async t => {
  setup(t, [file('Film.2160p.mkv')]);
  await assert.rejects(prepareCastStream('p', { id: 'tt123', position: 0 }), /limited to 1080p/);
});

test('casting moves a larger open stream to one that is really 1080p', { skip: process.platform === 'win32' }, async t => {
  // One 1080p label is wrong: that file is 4K too, so the cast must go on to the next one.
  const names = ['Film.Wrong.1080p.mkv', 'Film.Right.1080p.mkv', 'Film.2160p.mkv'];
  const play = setup(t, names.map(n => file(n)));
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).includes('/stream/')
    ? Response.json({ streams: names.map(n => file(n)) }) : new Response(null, { status: 404 }));
  const root = mkdtempSync(join(tmpdir(), 'hd-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const count = join(root, 'count'), path = process.env.FFPROBE = join(root, 'ffprobe');
  const out = (width: number, height: number) => JSON.stringify({ format: { duration: '100' }, streams: [{ index: 0, codec_type: 'video', codec_name: 'hevc', width, height }] });
  // Probe order: the open 4K stream, the wrong label, then the right one.
  writeFileSync(path, `#!/bin/sh\necho x >> ${count}\nif [ $(wc -l < ${count}) -ge 3 ]; then echo '${out(1920, 1080)}'; else echo '${out(3840, 1600)}'; fi\n`);
  chmodSync(path, 0o755);
  const { body, app } = await play();
  assert.equal(body.sources.length, 3);
  const open = body.sources[2];
  const post = (ticket: string) => app.request('/api/web/cast-source/' + ticket, { method: 'POST', headers: { authorization: 'Bearer x' } });
  const response = await post(open);
  assert.equal(response.status, 200);
  const { ticket } = await response.json() as { ticket: string };
  assert.ok(ticket && !body.sources.includes(ticket));
  assert.equal(await castableEntry(open), false);
  assert.equal(await castableEntry(ticket), true);
  assert.deepEqual(await (await post(ticket)).json(), { ticket });
  assert.equal((await app.request(`/api/web/media/${open}/index.m3u8`)).status, 200);
  assert.equal((await post('missing')).status, 410);
});
