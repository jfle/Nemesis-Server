import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';
import { canonical, completion, match, seasonsCount, SEEDS } from '../src/metadata/personalization.js';

test('personalization rules mirror the player: genres, completion, seasons and best-match score', () => {
  assert.deepEqual(canonical('Sci-Fi & Fantasy'), ['science fiction', 'fantasy']);
  assert.deepEqual(canonical('Reality-TV'), ['reality']);
  assert.deepEqual(canonical(' Science Fiction '), ['science fiction']);
  assert.equal(SEEDS, 12);

  assert.equal(completion('Ended'), 'ended');
  assert.equal(completion('Canceled'), 'ended');
  assert.equal(completion('cancelled'), 'ended');
  assert.equal(completion('Continuing'), 'ongoing');
  assert.equal(completion('Returning Series'), 'ongoing');
  assert.equal(completion('In Production'), 'ongoing');
  assert.equal(completion('Pilot'), null);
  assert.equal(completion(null), null);

  const now = Date.parse('2026-12-26T00:00:00Z');
  assert.equal(seasonsCount([
    { seasonNumber: 0, airDate: '2019-01-01' },
    { seasonNumber: 1, airDate: '2020-01-01' },
    { seasonNumber: 2, airDate: null },
    { seasonNumber: 3, airDate: '2027-01-01' },
  ], now), 2);
  assert.equal(seasonsCount([{ seasonNumber: 0, airDate: '2019-01-01' }], now), null);

  const seeds = [
    { id: 'series:1', name: 'Newer', genres: ['Action', 'Sci-Fi'] },
    { id: 'series:2', name: 'Older', genres: ['Action', 'Sci-Fi'] },
  ];
  const found = match('series:9', ['Action', 'Science Fiction', 'Comedy'], seeds);
  // Two of three genres overlap for both seeds; the newer seed counts for more.
  assert.equal(found.title, 'Newer');
  assert.deepEqual(found.genres, ['Action', 'Science Fiction']);
  assert.ok(Math.abs(found.score - (2 / 3) * (1 + 1 / 1.15)) < 1e-9);
  // A title never matches itself, and a title without genres never matches.
  assert.equal(match('series:1', ['Horror'], [{ id: 'series:1', name: 'Only', genres: ['Horror'] }]).score, 0);
  assert.equal(match('series:9', [], seeds).score, 0);
  assert.equal(match('series:9', ['Romance'], seeds).score, 0);
});

test('Discover returns best matches, watched flags and detail facts for the browser player', async () => {
  const calls: URL[] = [];
  const details: Record<string, unknown> = {
    '101': {
      id: 101, name: 'Show A', genres: [{ id: 18, name: 'Drama' }, { id: 10765, name: 'Sci-Fi & Fantasy' }],
      status: 'Returning Series', episode_run_time: [45],
      seasons: [{ season_number: 0, air_date: '2019-01-01' }, { season_number: 1, air_date: '2020-01-01' }],
    },
    '102': {
      id: 102, name: 'Show B', genres: [{ id: 35, name: 'Comedy' }],
      status: 'Ended', episode_run_time: [22], seasons: [{ season_number: 1, air_date: '2020-01-01' }],
    },
    '103': {
      id: 103, name: 'Show C', genres: [{ id: 18, name: 'Drama' }],
      status: 'Canceled', episode_run_time: [60],
      seasons: [1, 2, 3, 4].map((n) => ({ season_number: n, air_date: `202${n - 1}-01-01` })),
    },
  };
  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token' },
    fetch: (async (input: string) => {
      const url = new URL(input);
      calls.push(url);
      if (url.pathname.endsWith('/discover/tv')) {
        return Response.json({
          total_pages: 2,
          results: [
            { id: 101, name: 'Show A', genre_ids: [18, 10765] },
            { id: 102, name: 'Show B', genre_ids: [35] },
            { id: 103, name: 'Show C', genre_ids: [18] },
          ],
        });
      }
      const hit = /\/tv\/(\d+)$/.exec(url.pathname);
      if (hit && details[hit[1]!]) return Response.json(details[hit[1]!]);
      return new Response('not found', { status: 404 });
    }) as typeof fetch,
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const path = '/api/metadata/discover';

    // Nothing finished yet: catalog order and an explicit empty history.
    const fresh = await jsonRequest(ctx.app, path + '?type=series&sort=match', { headers: account.headers });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.history, 'none');
    assert.equal(fresh.body.results[0].title, 'Show A');
    assert.equal(fresh.body.results[0].score, 0);
    assert.equal(fresh.body.results[0].runtime, undefined);
    assert.ok(calls[0]!.searchParams.get('sort_by')!.startsWith('popularity.desc'));
    assert.equal(calls.filter((url) => /\/tv\/\d+$/.test(url.pathname)).length, 0);

    // Finishing episode one of C and the only season of A seeds the taste profile.
    for (const [tmdbId, at] of [['103', '2026-12-19T20:00:00.000Z'], ['101', '2026-12-20T20:00:00.000Z']] as const) {
      await ctx.services.history.appendEvent(account.profileId, {
        mediaType: 'series', tmdbId, season: 1, episode: 1, eventType: 'watched', occurredAt: at,
      });
    }
    const before = calls.length;
    const result = await jsonRequest(ctx.app, path + '?type=series&sort=match&detail=1', { headers: account.headers });
    assert.equal(result.status, 200);
    assert.equal(result.body.history, 'ok');

    const a = result.body.results.find((entry: { tmdbId: string }) => entry.tmdbId === '101');
    const b = result.body.results.find((entry: { tmdbId: string }) => entry.tmdbId === '102');
    const c = result.body.results.find((entry: { tmdbId: string }) => entry.tmdbId === '103');
    // Genres come from the discover rows even without detail.
    assert.deepEqual(b.genres, ['Comedy']);
    // Facts come from the detail record.
    assert.equal(a.runtime, 45);
    assert.equal(a.seasons, 1);
    assert.equal(a.completion, 'ongoing');
    assert.equal(b.runtime, 22);
    assert.equal(b.seasons, 1);
    assert.equal(b.completion, 'ended');
    assert.equal(c.runtime, 60);
    assert.equal(c.seasons, 4);
    assert.equal(c.completion, 'ended');
    // Series with a finished episode count as watched; the rest do not.
    assert.equal(a.watched, true);
    assert.equal(b.watched, false);
    assert.equal(c.watched, true);
    // A shares Drama with the newest seed (C), so it is a best match; B shares nothing.
    assert.ok(a.score > 0);
    assert.equal(a.similarTo, 'Show C');
    assert.deepEqual(a.sharedGenres, ['Drama']);
    assert.equal(b.score, 0);
    assert.equal(b.similarTo, undefined);
    assert.ok(calls.slice(before).some((url) =>
      url.pathname.endsWith('/tv/102') && url.searchParams.get('append_to_response') === 'external_ids,credits'));

    // Cached pages and details are not fetched twice.
    const afterDetail = calls.length;
    const cached = await jsonRequest(ctx.app, path + '?type=series&sort=match&detail=1', { headers: account.headers });
    assert.equal(cached.body.cached, true);
    assert.equal(cached.body.results.find((entry: { tmdbId: string }) => entry.tmdbId === '101').completion, 'ongoing');
    assert.equal(calls.length, afterDetail);

    // Other profiles see their own history, and invalid detail values are rejected.
    const other = await seedAccount(ctx.services, ctx.config, { subject: 'local-sub-2', email: 'other@example.com' });
    const theirs = await jsonRequest(ctx.app, path + '?type=series&sort=match', { headers: other.headers });
    assert.equal(theirs.body.history, 'none');
    assert.equal(theirs.body.results.find((entry: { tmdbId: string }) => entry.tmdbId === '101').watched, false);
    assert.equal((await jsonRequest(ctx.app, path + '?detail=2', { headers: account.headers })).status, 400);
  } finally {
    await ctx.close();
  }
});
