import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import type { AppEnv } from '../src/http/context.js';
import { registerPlayerSource } from '../src/entries/player-source.js';
import { streamSource } from '../src/entries/streams.js';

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
