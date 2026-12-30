import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import type { AppEnv } from '../src/http/context.js';
import { registerPlayerSource } from '../src/entries/player-source.js';
import { hardwareTrack, streamSource, videoSettings } from '../src/entries/streams.js';

test('paired players share the configured source without receiving its install link', async t => {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('services', { auth: { authenticate: async () => ({}) } } as any);
    await next();
  });
  app.onError((e: any, c) => c.json({}, e.status ?? 500));
  registerPlayerSource(app);
  const old = process.env.AIOSTREAMS_URL;
  t.after(() => { if (old === undefined) delete process.env.AIOSTREAMS_URL; else process.env.AIOSTREAMS_URL = old; });
  const path = '/api/player/source';
  const headers = {authorization: 'Bearer device', 'content-type': 'application/json'};
  const post = (resource: string) => app.request(path, {method: 'POST', headers, body: JSON.stringify({resource})});
  delete process.env.AIOSTREAMS_URL;
  assert.equal((await app.request(path)).status, 401);
  assert.deepEqual(await (await app.request(path, {headers})).json(), {source:null});
  assert.equal((await post('manifest.json')).status, 404);
  const base = 'https://example.org/stremio/account/private/';
  process.env.AIOSTREAMS_URL = base + 'configure?page=other-apps';
  assert.deepEqual(streamSource(), [base + 'manifest.json']);
  const state = await (await app.request(path, {headers})).text();
  assert.match(state, /^\{"source":"[a-f0-9]{64}"\}$/);
  for (const bad of ['https://other.example', '../manifest.json', 'stream/movie/../manifest.json','stream/movie/foo%2fbar.json']) {
    assert.equal((await post(bad)).status, 400);
  }
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requested.push(url);
    assert.equal(init.redirect, 'error');
    return Response.json({ id: 'private', resources: ['stream'], streams: [{name:'test'}], subtitles: [] });
  });
  for (const key of ['manifest.json','stream/series/tt123:1:2.json','subtitles/movie/tt123/filename=Test%20Film.mkv.json']) {
    const response = await post(key);
    assert.equal(response.status, 200);
    assert.equal(requested.at(-1), base + key);
    assert.doesNotMatch(await response.text(), /private/);
  }
});

test('transcodes to capped 8-bit video and lowers the cost of 4K sources', () => {
  const hd = videoSettings({ width: 1920, height: 1080 });
  assert.ok(hd.output.includes('fps=24,scale=min(1920\\,iw):-2:flags=fast_bilinear,format=yuv420p'));
  assert.equal(hd.output[hd.output.indexOf('-maxrate') + 1], '6M');
  assert.ok(!hd.input.includes('-skip_frame'));
  const uhd = videoSettings({ width: 3840, height: 1600 });
  assert.ok(uhd.output.some(x => x.includes('min(854\\,iw)') && x.includes('format=yuv420p')));
  assert.equal(uhd.output[uhd.output.indexOf('-maxrate') + 1], '2M');
  assert.ok(uhd.input.includes('-skip_frame'));
  assert.deepEqual(videoSettings(), hd);
});

test('hardware decoding shows 4K sources at 1080p and is limited to formats the decoder accepts', () => {
  const uhd = videoSettings({ width: 3840, height: 2160, pix_fmt: 'yuv420p10le' }, true);
  assert.deepEqual(uhd.input, ['-hwaccel', 'drm', '-hwaccel_output_format', 'drm_prime']);
  assert.ok(uhd.output[1].startsWith('hwdownload,format=yuv420p10le,fps=24,'));
  assert.ok(uhd.output.some(x => x.includes('min(1920\\,iw)') && x.includes('format=yuv420p')));
  assert.equal(uhd.output[uhd.output.indexOf('-maxrate') + 1], '6M');
  const hd = videoSettings({ width: 1920, height: 1080, pix_fmt: 'yuv420p10le' }, true);
  assert.ok(hd.output[1].startsWith('hwdownload,format=yuv420p10le,') && hd.output[1].includes('min(1920\\,iw)'));
  assert.ok(hardwareTrack({ codec_name: 'hevc', pix_fmt: 'yuv420p10le' }));
  assert.ok(hardwareTrack({ codec_name: 'hevc', pix_fmt: 'yuv420p' }));
  assert.ok(!hardwareTrack({ codec_name: 'hevc', pix_fmt: 'yuv422p10le' }));
  assert.ok(!hardwareTrack({ codec_name: 'h264', pix_fmt: 'yuv420p' }));
  assert.ok(!hardwareTrack());
});
