import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Hono } from 'hono';
import type { AppEnv } from '../src/http/context.js';
import { aboveHd, prepareCastStream, registerStreams } from '../src/entries/streams.js';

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

test('the web player is offered only streams up to 1080p', async t => {
  const play = setup(t, [file('Film.2160p.mkv'), file('Film.1080p.mkv'), file('Film.720p.mkv'), file('Film.mkv', '4K')]);
  const { body } = await play();
  assert.equal(body.sources.length, 2);
  assert.equal(body.onlyAboveHd, undefined);
  assert.equal((await play('?availability=1')).body.instant, true);
});

test('a title with only larger streams says so and is not listed as instant', async t => {
  const play = setup(t, [file('Film.2160p.mkv')]);
  assert.deepEqual((await play()).body, { sources: [], onlyAboveHd: true });
  assert.equal((await play('?availability=1')).body.instant, false);
});

test('casting a title refuses one that has only larger streams', async t => {
  setup(t, [file('Film.2160p.mkv')]);
  await assert.rejects(prepareCastStream('p', { id: 'tt123', position: 0 }), /limited to 1080p/);
});

test('a mislabelled 4K stream is refused when it opens', { skip: process.platform === 'win32' }, async t => {
  const play = setup(t, [file('Film.1080p.mkv')]);
  const root = mkdtempSync(join(tmpdir(), 'hd-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const status = async (width: number, height: number) => {
    const path = process.env.FFPROBE = join(root, 'ffprobe-' + width);
    const out = JSON.stringify({ format: { duration: '100' }, streams: [{ index: 0, codec_type: 'video', codec_name: 'hevc', width, height }] });
    writeFileSync(path, `#!/bin/sh\necho '${out}'\n`);
    chmodSync(path, 0o755);
    const { body, app } = await play();
    return (await app.request(`/api/web/media/${body.sources[0]}/index.m3u8`)).status;
  };
  assert.equal(await status(3840, 1600), 502);
  assert.equal(await status(1920, 1080), 200);
});
