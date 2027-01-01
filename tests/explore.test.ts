import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';
import { readFilters } from '../src/explore/service.js';

const movie = (id: number, title: string, genre_ids: number[], extra = {}) => ({
  id, title, genre_ids, release_date: '2020-01-01', vote_average: 7.5, vote_count: 3000, poster_path: `/p${id}.jpg`,
  backdrop_path: `/b${id}.jpg`, overview: title, original_language: 'en', origin_country: ['US'], ...extra,
});
const TITLES = [movie(1, 'Heist', [80, 53]), movie(2, 'Getaway', [80, 53]), movie(3, 'Haunted', [27, 53]), movie(4, 'Robbery', [80])];

function tmdb(calls: URL[]) {
  return (async (input: string) => {
    const url = new URL(input);
    calls.push(url);
    const path = url.pathname.replace('/3', '');
    if (path === '/discover/movie') {
      const without = (url.searchParams.get('without_genres') ?? '').split(/[,|]/).map(Number);
      return Response.json({ total_pages: 1, results: url.searchParams.get('page') === '1' ? TITLES.filter((x) => !x.genre_ids.some((g) => without.includes(g))) : [] });
    }
    const detail = /^\/movie\/(\d+)$/.exec(path);
    const found = detail && TITLES.find((x) => x.id === Number(detail[1]));
    if (found) return Response.json({
      ...found, genres: found.genre_ids.map((id) => ({ id })), external_ids: { imdb_id: `tt000000${found.id}` },
      credits: { cast: [{ id: 50, name: 'Lead Actor', order: 0 }], crew: [] }, keywords: { keywords: [] },
      recommendations: { results: found.id === 1 ? [TITLES[1], TITLES[2]] : [] }, 'watch/providers': { results: {} },
    });
    return Response.json({ results: [], total_pages: 1 });
  }) as unknown as typeof fetch;
}

test('readFilters keeps known values and drops everything else', () => {
  const f = readFilters({ type: 'x', genres: ['crime', 'nope'], theme: 'constructor', providers: 'netflix', include: ['tt1', '../x'], minRating: 99, from: 3, sort: 'rating' });
  assert.deepEqual([f.type, f.genres, f.theme, f.providers, f.include, f.minRating, f.from, f.sort, f.unseen], ['all', ['crime'], '', [], ['tt1'], 9, null, 'rating', true]);
});

test('Explore combines filters, understands a refusal without AI and learns from answers', async () => {
  const calls: URL[] = [];
  const ctx = await createTestContext({ config: { tmdbReadToken: 'test-read-token' }, fetch: tmdb(calls) });
  try {
    const me = await seedAccount(ctx.services, ctx.config);
    const call = (path: string, method = 'GET', body?: unknown) => jsonRequest(ctx.app, path, { method, body, headers: me.headers });
    const titles = (r: { body: any }) => r.body.results.map((x: any) => x.title).sort();

    assert.equal((await jsonRequest(ctx.app, '/api/explore/home')).status, 401);

    const all = await call('/api/explore/search', 'POST', { filters: { type: 'movie', genres: ['thriller'] } });
    assert.equal(all.status, 200);
    assert.ok(titles(all).includes('Haunted'));
    assert.match(all.body.results[0].imdbId, /^tt\d+$/);

    const asked = await call('/api/explore/ask', 'POST', { text: 'θρίλερ ταινία, όχι τρόμου' });
    assert.equal(asked.status, 200);
    assert.deepEqual([asked.body.filters.type, asked.body.filters.genres, asked.body.filters.without], ['movie', ['thriller'], ['horror']]);
    assert.ok(!titles(asked).includes('Haunted'));

    // A liked title shapes suggestions and is not suggested itself; a refused one disappears everywhere.
    assert.equal((await call('/api/explore/feedback', 'PUT', { mediaType: 'movie', tmdbId: '1', value: 'like' })).status, 200);
    assert.equal((await call('/api/explore/feedback', 'PUT', { mediaType: 'movie', tmdbId: '3', value: 'dislike' })).status, 200);
    const home = await call('/api/explore/home?type=movie');
    assert.equal(home.status, 200);
    const shown = [home.body.hero, ...home.body.rows.flatMap((r: any) => r.items)].filter(Boolean).map((x: any) => x.title);
    assert.ok(shown.includes('Getaway'));
    assert.ok(!shown.includes('Haunted'));
    assert.ok(!titles(await call('/api/explore/search', 'POST', { filters: { type: 'movie', genres: ['thriller'] } })).includes('Haunted'));
    assert.equal((await call('/api/explore/feedback', 'PUT', { mediaType: 'movie', tmdbId: '3', value: 'hate' })).status, 400);
  } finally { await ctx.close(); }
});

test('Saved rows belong to one profile', async () => {
  const ctx = await createTestContext();
  try {
    const a = await seedAccount(ctx.services, ctx.config);
    const b = await seedAccount(ctx.services, ctx.config, { subject: 'sub-two', email: 'two@example.com' });
    const put = await jsonRequest(ctx.app, '/api/explore/shelves', { method: 'PUT', headers: a.headers, body: { shelves: [{ name: ' Crime ', filters: { genres: ['crime'] } }] } });
    assert.equal(put.status, 200);
    assert.equal(put.body.shelves[0].name, 'Crime');
    assert.equal((await jsonRequest(ctx.app, '/api/explore/options', { headers: a.headers })).body.shelves.length, 1);
    assert.deepEqual((await jsonRequest(ctx.app, '/api/explore/options', { headers: b.headers })).body.shelves, []);
    assert.equal((await jsonRequest(ctx.app, '/api/explore/shelves', { method: 'PUT', headers: a.headers, body: { shelves: [{ name: '' }] } })).status, 400);
  } finally { await ctx.close(); }
});
