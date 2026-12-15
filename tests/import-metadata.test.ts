import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';

const stremioPayload = {
  library: {
    metas: [
      {
        _id: 'tt0133093',
        type: 'movie',
        name: 'The Matrix',
        year: 1999,
        poster: 'https://example.com/matrix.jpg',
        background: 'https://example.com/matrix-bg.jpg',
        description: 'A hacker learns the truth.',
        runtime: 136,
        genres: ['Action'],
        state: {
          watched: true,
          timesWatched: 1,
          lastWatched: '2026-11-01T20:00:00.000Z',
          duration: 8160000,
          timeOffset: 8160000,
        },
      },
      {
        _id: 'tt0903747',
        type: 'series',
        name: 'Breaking Bad',
        year: 2008,
        state: {
          video_id: 'tt0903747:1:1',
          timeOffset: 600000,
          duration: 2880000,
          lastWatched: '2026-11-02T21:00:00.000Z',
        },
      },
      {
        _id: 'tt9999999',
        type: 'channel',
        name: 'Some Channel',
      },
    ],
  },
  ratings: [
    { _id: 'tt0133093', rating: 9, type: 'movie' },
  ],
  watched: {
    'tt0903747:1:2': true,
  },
};

test('stremio import writes library items, events and ratings', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);

    const result = await ctx.services.importer.importDatastore(account.profileId, stremioPayload);
    assert.equal(result.itemsAdded, 2);
    assert.equal(result.itemsSkipped, 1);
    assert.equal(result.ratingsImported, 1);
    // Movie watched + series progress + watched map entry.
    assert.equal(result.eventsImported, 3);
    assert.ok(result.jobId);

    const libraries = await ctx.services.library.listLibraries(account.profileId);
    const page = await ctx.services.library.listItems(account.profileId, libraries[0]!.id, { limit: 10, offset: 0 });
    assert.equal(page.total, 2);

    const matrix = page.items.find((item) => item.tmdbId === 'tt0133093');
    assert.ok(matrix);
    assert.equal(matrix.mediaType, 'movie');
    assert.equal(matrix.state.watched, true);
    assert.deepEqual(matrix.externalIds, { imdb: 'tt0133093' });

    const breakingBad = page.items.find((item) => item.tmdbId === 'tt0903747');
    assert.ok(breakingBad);
    assert.equal(breakingBad.mediaType, 'series');

    const seriesHistory = await ctx.services.history.mediaHistory(account.profileId, 'series', 'tt0903747');
    assert.equal(seriesHistory.targets.length, 2);
    const episodeOne = seriesHistory.targets.find((target) => target.episode === 1);
    const episodeTwo = seriesHistory.targets.find((target) => target.episode === 2);
    assert.ok(episodeOne);
    assert.ok(episodeTwo);
    assert.equal(episodeOne.watched, false);
    assert.equal(episodeTwo.watched, true);

    const rating = await ctx.services.ratings.getRating(account.profileId, {
      mediaType: 'movie',
      tmdbId: 'tt0133093',
    });
    assert.equal(rating?.rating, 9);

    const jobs = await ctx.services.importer.listJobs(account.profileId);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.status, 'completed');
  } finally {
    await ctx.close();
  }
});

test('re-importing the same datastore is idempotent for events', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    await ctx.services.importer.importDatastore(account.profileId, stremioPayload);

    const before = await ctx.db.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM viewing_events');
    const second = await ctx.services.importer.importDatastore(account.profileId, stremioPayload);
    const after = await ctx.db.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM viewing_events');

    assert.equal(Number(after!.count), Number(before!.count));
    assert.equal(second.itemsAdded, 0);
    assert.equal(second.itemsUpdated, 2);
  } finally {
    await ctx.close();
  }
});

test('dry run reports counts without writing', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const result = await ctx.services.importer.importDatastore(account.profileId, stremioPayload, { dryRun: true });
    assert.equal(result.dryRun, true);
    assert.equal(result.itemsAdded, 2);
    assert.equal(result.jobId, null);

    const events = await ctx.db.query<{ count: number }>('SELECT COUNT(*) AS count FROM viewing_events');
    assert.equal(Number(events[0]!.count), 0);
    const items = await ctx.db.query<{ count: number }>('SELECT COUNT(*) AS count FROM library_items');
    assert.equal(Number(items[0]!.count), 0);
  } finally {
    await ctx.close();
  }
});

test('import route accepts a stremio payload', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const response = await jsonRequest(ctx.app, '/api/import/stremio?dryRun=true', {
      method: 'POST',
      headers: account.headers,
      body: stremioPayload,
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.import.dryRun, true);
    assert.equal(response.body.import.itemsAdded, 2);
  } finally {
    await ctx.close();
  }
});

test('metadata details are cached and normalised', async () => {
  let calls = 0;
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls += 1;
    assert.ok(url.includes('/movie/603'));
    return new Response(
      JSON.stringify({
        id: 603,
        title: 'The Matrix',
        original_title: 'The Matrix',
        release_date: '1999-03-31',
        poster_path: '/matrix.jpg',
        backdrop_path: '/matrix-bg.jpg',
        overview: 'A hacker learns the truth.',
        runtime: 136,
        vote_average: 8.2,
        genres: [{ id: 28, name: 'Action' }],
        external_ids: { imdb_id: 'tt0133093' },
        status: 'Released',
        production_countries: [{ iso_3166_1: 'US', name: 'United States' }],
        credits: {
          cast: [
            { name: 'Hugo Weaving', character: 'Agent Smith', order: 1 },
            { name: 'Keanu Reeves', character: 'Neo', order: 0, profile_path: '/keanu.jpg' },
          ],
          crew: [
            { name: 'Joel Silver', job: 'Producer' },
            { name: 'Lana Wachowski', job: 'Director' },
            { name: 'Lilly Wachowski', job: 'Director' },
          ],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token' },
    fetch: fetchImpl,
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const first = await jsonRequest(ctx.app, '/api/metadata/movie/603', { headers: account.headers });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.details.title, 'The Matrix');
    assert.equal(first.body.details.year, 1999);
    assert.equal(first.body.details.runtimeMinutes, 136);
    assert.deepEqual(first.body.details.genres, ['Action']);
    assert.equal(first.body.details.poster, 'https://image.tmdb.org/t/p/w500/matrix.jpg');
    assert.equal(first.body.details.backdrop, 'https://image.tmdb.org/t/p/w1280/matrix-bg.jpg');
    assert.deepEqual(first.body.details.cast, [
      { name: 'Keanu Reeves', character: 'Neo', profile: 'https://image.tmdb.org/t/p/w185/keanu.jpg' },
      { name: 'Hugo Weaving', character: 'Agent Smith', profile: null },
    ]);
    assert.deepEqual(first.body.details.directors, ['Lana Wachowski', 'Lilly Wachowski']);
    assert.deepEqual(first.body.details.countries, ['United States']);
    assert.equal(first.body.details.externalIds.imdb_id, 'tt0133093');
    assert.equal(first.body.details.externalIds.imdb, 'tt0133093');

    const second = await jsonRequest(ctx.app, '/api/metadata/movie/603', { headers: account.headers });
    assert.equal(second.status, 200);
    assert.equal(calls, 1);

    const status = await jsonRequest(ctx.app, '/api/metadata/status', { headers: account.headers });
    assert.equal(status.body.enabled, true);
  } finally {
    await ctx.close();
  }
});

test('series details parse creators, countries and episode runtime; season episodes carry ratings', async () => {
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/season/')) {
      return new Response(
        JSON.stringify({
          season_number: 1,
          name: 'Season 1',
          episodes: [
            {
              episode_number: 1,
              name: 'Pilot',
              overview: 'The pilot.',
              air_date: '2008-01-20',
              runtime: 55,
              still_path: '/ep1.jpg',
              vote_average: 8.5,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    assert.ok(url.includes('/tv/9999'), url);
    return new Response(
      JSON.stringify({
        id: 9999,
        name: 'Some Show',
        first_air_date: '2008-01-20',
        episode_run_time: [55, 58],
        vote_average: 9.1,
        genres: [{ id: 18, name: 'Drama' }],
        created_by: [{ name: 'Ada Creator' }],
        production_countries: [{ iso_3166_1: 'GB', name: 'United Kingdom' }],
        credits: { cast: [{ name: 'Lead Actor', character: 'Hero', order: 0 }], crew: [] },
        seasons: [{ season_number: 1, name: 'Season 1', episode_count: 10 }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token' },
    fetch: fetchImpl,
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const details = await jsonRequest(ctx.app, '/api/metadata/series/9999', { headers: account.headers });
    assert.equal(details.status, 200, JSON.stringify(details.body));
    assert.equal(details.body.details.runtimeMinutes, 55);
    assert.deepEqual(details.body.details.directors, ['Ada Creator']);
    assert.deepEqual(details.body.details.countries, ['United Kingdom']);
    assert.deepEqual(details.body.details.cast, [{ name: 'Lead Actor', character: 'Hero', profile: null }]);

    const season = await jsonRequest(ctx.app, '/api/metadata/series/9999/seasons/1', { headers: account.headers });
    assert.equal(season.status, 200, JSON.stringify(season.body));
    assert.equal(season.body.season.episodes[0].name, 'Pilot');
    assert.equal(season.body.season.episodes[0].voteAverage, 8.5);
    assert.equal(season.body.season.episodes[0].still, 'https://image.tmdb.org/t/p/w300/ep1.jpg');
  } finally {
    await ctx.close();
  }
});

test('metadata is reported as unavailable when not configured', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const status = await jsonRequest(ctx.app, '/api/metadata/status', { headers: account.headers });
    assert.equal(status.body.enabled, false);

    const search = await jsonRequest(ctx.app, '/api/metadata/search?query=matrix', { headers: account.headers });
    assert.equal(search.status, 503);
    assert.equal(search.body.error.code, 'service_unavailable');
  } finally {
    await ctx.close();
  }
});

// ---------------------------------------------------------------- TMDB match

interface TmdbFindEntry {
  movie?: Record<string, unknown>;
  tv?: Record<string, unknown>;
}

/** Builds a Stremio watched bitfield the way stremio-core serialises it. */
function watchedBitfield(anchorVideoId: string, anchorLength: number, watchedIndexes: number[]): string {
  const bytes = new Uint8Array(Math.ceil(anchorLength / 8));
  for (const index of watchedIndexes) bytes[index >> 3] |= 1 << (index & 7);
  const packed = deflateSync(bytes).toString('base64');
  return `${anchorVideoId}:${anchorLength}:${packed}`;
}

/** Stubs the Cinemeta video-ids batch endpoint; records requested imdb ids. */
function cinemetaStub(table: Record<string, string[]>): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const marker = '/catalog/series/video-ids/imdbIds=';
    const at = url.pathname.indexOf(marker);
    if (at < 0) return new Response('not found', { status: 404 });
    const ids = decodeURIComponent(url.pathname.slice(at + marker.length)).split(',').filter(Boolean);
    calls.push(...ids);
    return new Response(
      JSON.stringify({
        metasDetailed: ids.map((id) => ({ id, videos: table[id] ?? [] })),
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

/** Stubs `/find/:id` and records the ids actually looked up. */
function tmdbFindStub(table: Record<string, TmdbFindEntry>): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const id = url.pathname.split('/').pop() ?? '';
    calls.push(id);
    const entry = table[id] ?? {};
    return new Response(
      JSON.stringify({
        movie_results: entry.movie ? [entry.movie] : [],
        tv_results: entry.tv ? [entry.tv] : [],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const matrixFind = {
  id: 603,
  title: 'The Matrix',
  original_title: 'The Matrix',
  release_date: '1999-03-31',
  poster_path: '/matrix.jpg',
  backdrop_path: '/matrix-bg.jpg',
  overview: 'TMDB overview.',
};
const breakingBadFind = {
  id: 1396,
  name: 'Breaking Bad',
  original_name: 'Breaking Bad',
  first_air_date: '2008-01-20',
  poster_path: '/bb.jpg',
  backdrop_path: '/bb-bg.jpg',
  overview: 'TMDB series overview.',
};

test('import resolves IMDb ids to TMDB ids for items, history and ratings', async () => {
  const stub = tmdbFindStub({ tt0133093: { movie: matrixFind }, tt0903747: { tv: breakingBadFind } });
  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token', importTmdbLookupLimit: 20 },
    fetch: stub.fetch,
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const result = await ctx.services.importer.importDatastore(account.profileId, stremioPayload);

    assert.equal(result.itemsAdded, 2);
    assert.equal(result.itemsMatched, 2);
    assert.equal(result.itemsUnmatched, 0);
    assert.deepEqual(stub.calls.sort(), ['tt0133093', 'tt0903747']);

    const libraries = await ctx.services.library.listLibraries(account.profileId);
    const page = await ctx.services.library.listItems(account.profileId, libraries[0]!.id, { limit: 10, offset: 0 });
    assert.equal(page.total, 2);

    const matrix = page.items.find((item) => item.tmdbId === '603');
    assert.ok(matrix, 'matrix is stored under its TMDB id');
    assert.deepEqual(matrix.externalIds, { imdb: 'tt0133093', tmdb: '603' });
    assert.equal(matrix.year, 1999);
    // Stremio supplied the artwork, so TMDB must not overwrite it.
    assert.equal(matrix.poster, 'https://example.com/matrix.jpg');

    const breakingBad = page.items.find((item) => item.tmdbId === '1396');
    assert.ok(breakingBad, 'series is stored under its TMDB id');
    assert.deepEqual(breakingBad.externalIds, { imdb: 'tt0903747', tmdb: '1396' });
    // Stremio had no poster for the series; the TMDB match fills the gap.
    assert.equal(breakingBad.poster, 'https://image.tmdb.org/t/p/w500/bb.jpg');

    // Ratings and episode history follow the same identity as the item.
    const rating = await ctx.services.ratings.getRating(account.profileId, { mediaType: 'movie', tmdbId: '603' });
    assert.equal(rating?.rating, 9);
    assert.equal(await ctx.services.ratings.getRating(account.profileId, { mediaType: 'movie', tmdbId: 'tt0133093' }), null);

    const seriesHistory = await ctx.services.history.mediaHistory(account.profileId, 'series', '1396');
    assert.equal(seriesHistory.targets.length, 2);
    assert.equal(seriesHistory.targets.find((target) => target.episode === 2)?.watched, true);
    // No events were written under the raw IMDb id.
    await assert.rejects(
      ctx.services.history.mediaHistory(account.profileId, 'series', 'tt0903747'),
      /No viewing history/,
    );
  } finally {
    await ctx.close();
  }
});

test('unmatched and failed lookups fall back to the Stremio id', async () => {
  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token', importTmdbLookupLimit: 20 },
    // An empty `/find` answer for both ids: the import must still complete.
    fetch: tmdbFindStub({}).fetch,
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const result = await ctx.services.importer.importDatastore(account.profileId, stremioPayload);

    assert.equal(result.itemsAdded, 2);
    assert.equal(result.itemsMatched, 0);
    assert.equal(result.itemsUnmatched, 2);
    assert.ok(result.warnings.some((warning) => warning.includes('No TMDB movie match for tt0133093')));

    const libraries = await ctx.services.library.listLibraries(account.profileId);
    const page = await ctx.services.library.listItems(account.profileId, libraries[0]!.id, { limit: 10, offset: 0 });
    assert.ok(page.items.every((item) => !/^\d+$/.test(item.tmdbId)));
    assert.equal(page.items.find((item) => item.tmdbId === 'tt0133093')?.externalIds.imdb, 'tt0133093');
  } finally {
    await ctx.close();
  }

  const broken = await createTestContext({
    config: { tmdbReadToken: 'test-read-token', importTmdbLookupLimit: 20 },
    fetch: (async () => {
      throw new Error('network down');
    }) as typeof fetch,
  });
  try {
    const account = await seedAccount(broken.services, broken.config);
    const result = await broken.services.importer.importDatastore(account.profileId, stremioPayload);
    assert.equal(result.itemsAdded, 2, 'a TMDB outage must not fail the import');
    assert.equal(result.itemsMatched, 0);
    assert.ok(result.warnings.some((warning) => warning.includes('TMDB lookup failed')));
  } finally {
    await broken.close();
  }
});

test('the lookup budget bounds live TMDB traffic', async () => {
  const stub = tmdbFindStub({ tt0133093: { movie: matrixFind }, tt0903747: { tv: breakingBadFind } });
  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token', importTmdbLookupLimit: 1 },
    fetch: stub.fetch,
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const result = await ctx.services.importer.importDatastore(account.profileId, stremioPayload);

    assert.equal(stub.calls.length, 1, 'only one live lookup is allowed');
    assert.equal(result.itemsMatched, 1);
    assert.ok(result.warnings.some((warning) => warning.includes('TMDB lookup limit reached')));

    const libraries = await ctx.services.library.listLibraries(account.profileId);
    const page = await ctx.services.library.listItems(account.profileId, libraries[0]!.id, { limit: 10, offset: 0 });
    assert.equal(page.items.filter((item) => /^\d+$/.test(item.tmdbId)).length, 1);
    assert.equal(page.items.filter((item) => item.tmdbId.startsWith('tt')).length, 1);
  } finally {
    await ctx.close();
  }
});

test('a cached match does not consume the budget', async () => {
  const stub = tmdbFindStub({ tt0133093: { movie: matrixFind }, tt0903747: { tv: breakingBadFind } });
  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token', importTmdbLookupLimit: 2 },
    fetch: stub.fetch,
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    await ctx.services.importer.importDatastore(account.profileId, stremioPayload);
    assert.equal(stub.calls.length, 2);

    // A second import reuses the cache, so it stays within a budget of 2.
    const second = await ctx.services.importer.importDatastore(account.profileId, stremioPayload);
    assert.equal(stub.calls.length, 2);
    assert.equal(second.itemsUpdated, 2);
    assert.equal(second.itemsMatched, 2);
    assert.ok(!second.warnings.some((warning) => warning.includes('limit reached')));
  } finally {
    await ctx.close();
  }
});

test('dry runs and tmdb: ids never hit the network', async () => {
  const stub = tmdbFindStub({ tt0133093: { movie: matrixFind }, tt0903747: { tv: breakingBadFind } });
  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token', importTmdbLookupLimit: 20 },
    fetch: stub.fetch,
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const dry = await ctx.services.importer.importDatastore(account.profileId, stremioPayload, { dryRun: true });
    assert.equal(dry.itemsMatched, 0);
    assert.equal(stub.calls.length, 0, 'dry run must not call TMDB');

    const prefixed = await ctx.services.importer.importDatastore(account.profileId, {
      library: { metas: [{ _id: 'tmdb:603', type: 'movie', name: 'The Matrix' }] },
    });
    assert.equal(stub.calls.length, 0, 'an explicit tmdb: id needs no lookup');
    assert.equal(prefixed.itemsMatched, 1);

    const libraries = await ctx.services.library.listLibraries(account.profileId);
    const page = await ctx.services.library.listItems(account.profileId, libraries[0]!.id, { limit: 10, offset: 0 });
    const item = page.items.find((entry) => entry.tmdbId === '603');
    assert.ok(item);
    assert.deepEqual(item.externalIds, { tmdb: '603' });
  } finally {
    await ctx.close();
  }
});

test('malformed ids, years and titles are skipped or sanitised, not fatal', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const payload = {
      metas: [
        // '.' is outside the id pattern the library validators enforce.
        { _id: 'tmdbc.731067', type: 'movie', name: 'Bird Box Collection' },
        { _id: 'a'.repeat(65), type: 'movie', name: 'Id Too Long' },
        {
          _id: 'tt0133093',
          type: 'movie',
          name: 'The Matrix',
          year: 9999,
          state: { watched: true, timesWatched: 1 },
        },
        { _id: 'tt0111161', type: 'movie', name: 'x'.repeat(301) },
      ],
      ratings: [{ _id: 'tmdbc.731067', rating: 8, type: 'movie' }],
      watched: { 'tmdbc.731067:1:1': true },
    };

    const dry = await ctx.services.importer.importDatastore(account.profileId, payload, { dryRun: true });
    assert.equal(dry.itemsAdded, 2);
    assert.equal(dry.itemsSkipped, 2);

    const result = await ctx.services.importer.importDatastore(account.profileId, payload);
    assert.equal(result.itemsAdded, 2);
    assert.equal(result.itemsSkipped, 2);
    assert.equal(result.eventsImported, 1);
    assert.equal(result.eventsSkipped, 1);
    assert.equal(result.ratingsImported, 0);
    assert.ok(result.warnings.some((warning) => warning.includes('tmdbc.731067')));
    assert.ok(result.jobId);

    const jobs = await ctx.services.importer.listJobs(account.profileId);
    assert.equal(jobs[0]!.status, 'completed');

    const libraries = await ctx.services.library.listLibraries(account.profileId);
    const page = await ctx.services.library.listItems(account.profileId, libraries[0]!.id, { limit: 10, offset: 0 });
    assert.equal(page.total, 2);
    const matrix = page.items.find((item) => item.tmdbId === 'tt0133093');
    assert.ok(matrix);
    assert.equal(matrix.year, null);
    const longTitle = page.items.find((item) => item.tmdbId === 'tt0111161');
    assert.ok(longTitle);
    assert.equal(longTitle.title.length, 300);
  } finally {
    await ctx.close();
  }
});

test('watched bitfield decodes with anchor realignment and stays idempotent', async () => {
  // Bitfield was written when the list was [S1E1, S1E2, S1E3] with E1+E3
  // watched. Cinemeta now prepends a special (S0E1), so the anchor (S1E3)
  // sits at index 3 instead of the encoded length 3 - bits must shift.
  const stub = cinemetaStub({
    tt1234567: ['tt1234567:0:1', 'tt1234567:1:1', 'tt1234567:1:2', 'tt1234567:1:3', 'tt1234567:1:4'],
  });
  const ctx = await createTestContext({ fetch: stub.fetch });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const payload = {
      metas: [
        {
          _id: 'tt1234567',
          type: 'series',
          name: 'Realigned Show',
          state: {
            watched: watchedBitfield('tt1234567:1:3', 3, [0, 2]),
            video_id: 'tt1234567:1:3',
            timeOffset: 0,
            duration: 3_600_000,
            lastWatched: '2026-11-02T21:00:00.000Z',
          },
        },
      ],
    };

    const dry = await ctx.services.importer.importDatastore(account.profileId, payload, { dryRun: true });
    assert.equal(dry.itemsAdded, 1);
    assert.equal(dry.eventsImported, 2, 'dry run counts decoded episodes');

    const result = await ctx.services.importer.importDatastore(account.profileId, payload);
    assert.equal(result.itemsAdded, 1);
    assert.equal(result.eventsImported, 2);
    assert.ok(stub.calls.includes('tt1234567'));

    const history = await ctx.services.history.mediaHistory(account.profileId, 'series', 'tt1234567');
    // All decoded episodes share the item's lastWatched timestamp, so target
    // order is unspecified — compare as a sorted set.
    assert.deepEqual(
      history.targets
        .map((target) => [target.season, target.episode, target.watched])
        .sort((a, b) => Number(a[0]) - Number(b[0]) || Number(a[1]) - Number(b[1])),
      [
        [1, 1, true],
        [1, 3, true],
      ],
    );

    const second = await ctx.services.importer.importDatastore(account.profileId, payload);
    assert.equal(second.itemsUpdated, 1);
    const historyAgain = await ctx.services.history.mediaHistory(account.profileId, 'series', 'tt1234567');
    assert.equal(historyAgain.targets.length, 2);
    const eventCount = await ctx.db.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM viewing_events');
    assert.equal(eventCount!.count, 2);
  } finally {
    await ctx.close();
  }
});

test('unanchored and malformed bitfields fall back to the last-played episode', async () => {
  const stub = cinemetaStub({
    tt2222222: ['tt2222222:1:1', 'tt2222222:1:2'],
    tt3333333: ['tt3333333:1:1', 'tt3333333:1:2', 'tt3333333:1:3'],
  });
  const ctx = await createTestContext({ fetch: stub.fetch });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const result = await ctx.services.importer.importDatastore(account.profileId, {
      metas: [
        {
          _id: 'tt2222222',
          type: 'series',
          name: 'Anchor Gone',
          state: {
            // Anchor episode no longer exists in the Cinemeta list.
            watched: watchedBitfield('tt2222222:1:9', 9, [0, 8]),
            video_id: 'tt2222222:2:1',
            timeOffset: 0,
            duration: 3_600_000,
            lastWatched: '2026-11-02T21:00:00.000Z',
          },
        },
        {
          _id: 'tt3333333',
          type: 'series',
          name: 'Malformed',
          state: {
            watched: 'tt3333333:1:2:@@@not-base64@@@',
            video_id: 'tt3333333:1:2',
            timeOffset: 600_000,
            duration: 3_600_000,
            lastWatched: '2026-11-03T21:00:00.000Z',
          },
        },
        {
          _id: 'tt4444444',
          type: 'series',
          name: 'Mid Episode',
          state: {
            // E1 watched, E2 currently in progress at 600s of 3600s.
            watched: watchedBitfield('tt4444444:1:1', 1, [0]),
            video_id: 'tt4444444:1:2',
            timeOffset: 600_000,
            duration: 3_600_000,
            lastWatched: '2026-11-04T21:00:00.000Z',
          },
        },
      ],
    });
    // tt4444444 is absent from the Cinemeta stub, so it also exercises the
    // list-unavailable fallback: E2 progress must still be imported.
    assert.equal(result.itemsAdded, 3);
    assert.equal(result.eventsImported, 3);
    assert.ok(result.warnings.some((warning) => warning.includes('tt2222222') && warning.includes('could not be aligned')));
    assert.ok(result.warnings.some((warning) => warning.includes('tt3333333') && warning.includes('could not decode')));

    const anchorGone = await ctx.services.history.mediaHistory(account.profileId, 'series', 'tt2222222');
    assert.deepEqual(
      anchorGone.targets.map((target) => [target.season, target.episode, target.watched]),
      [[2, 1, true]],
    );
    const malformed = await ctx.services.history.mediaHistory(account.profileId, 'series', 'tt3333333');
    assert.equal(malformed.targets.length, 1);
    assert.equal(malformed.targets[0]!.watched, false);
    assert.equal(malformed.targets[0]!.inProgress, true);
    const midEpisode = await ctx.services.history.mediaHistory(account.profileId, 'series', 'tt4444444');
    assert.equal(midEpisode.targets.length, 1);
    assert.deepEqual([midEpisode.targets[0]!.season, midEpisode.targets[0]!.episode], [1, 2]);
    assert.equal(midEpisode.targets[0]!.inProgress, true);
  } finally {
    await ctx.close();
  }
});

test('untouched placeholder series state is silent; prefixed video ids parse from the right', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const result = await ctx.services.importer.importDatastore(account.profileId, {
      metas: [
        {
          // Real Stremio shape for a saved-but-never-played series: every
          // counter zero, empty video_id/watched, season/episode placeholder.
          _id: 'tt0118276',
          type: 'series',
          name: 'Buffy the Vampire Slayer',
          state: {
            lastWatched: '2026-10-02T20:29:57.397114168Z',
            timeWatched: 0,
            timeOffset: 0,
            overallTimeWatched: 0,
            timesWatched: 0,
            flaggedWatched: 0,
            duration: 0,
            video_id: '',
            watched: '',
            season: 0,
            episode: 0,
          },
        },
        {
          // Playback happened (timeWatched > 0) but no episode state survives:
          // this one should still warn.
          _id: 'tt5555555',
          type: 'series',
          name: 'Played But Unmapped',
          state: {
            video_id: 'tt5555555:1:1',
            timeOffset: 0,
            duration: 3_600_000,
            timeWatched: 120_000,
            lastWatched: '2026-11-02T21:00:00.000Z',
          },
        },
        {
          _id: 'tmdb:999',
          type: 'series',
          name: 'Prefixed',
          state: {
            video_id: 'tmdb:999:2:3',
            timeOffset: 600_000,
            duration: 3_600_000,
            lastWatched: '2026-11-03T21:00:00.000Z',
          },
        },
      ],
    });
    assert.equal(result.itemsAdded, 3);
    assert.equal(result.eventsImported, 1);
    assert.equal(result.warnings.length, 1);
    assert.ok(result.warnings[0]!.includes('tt5555555'));

    await assert.rejects(
      ctx.services.history.mediaHistory(account.profileId, 'series', 'tt0118276'),
      /No viewing history/,
    );
    const prefixedHistory = await ctx.services.history.mediaHistory(account.profileId, 'series', '999');
    assert.equal(prefixedHistory.targets.length, 1);
    assert.deepEqual([prefixedHistory.targets[0]!.season, prefixedHistory.targets[0]!.episode], [2, 3]);
    assert.equal(prefixedHistory.targets[0]!.inProgress, true);
  } finally {
    await ctx.close();
  }
});

test('tmdb-keyed series aligns its bitfield via the state.video_id IMDb id', async () => {
  const stub = cinemetaStub({
    tt8888888: ['tt8888888:1:1', 'tt8888888:1:2', 'tt8888888:1:3'],
  });
  const ctx = await createTestContext({ fetch: stub.fetch });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const result = await ctx.services.importer.importDatastore(account.profileId, {
      metas: [
        {
          _id: 'tmdb:999',
          type: 'series',
          name: 'Sherlock & Daughter',
          state: {
            // Anchor is in tmdb: id format; video_id carries the tt… id.
            watched: watchedBitfield('tmdb:999:1:2', 2, [0, 1]),
            video_id: 'tt8888888:1:2',
            timeOffset: 0,
            duration: 3_600_000,
            lastWatched: '2026-11-02T21:00:00.000Z',
          },
        },
      ],
    });
    assert.equal(result.itemsAdded, 1);
    assert.equal(result.eventsImported, 2);
    assert.equal(result.warnings.length, 0);
    assert.ok(stub.calls.includes('tt8888888'));

    const history = await ctx.services.history.mediaHistory(account.profileId, 'series', '999');
    assert.deepEqual(
      history.targets
        .map((target) => [target.season, target.episode, target.watched])
        .sort((a, b) => Number(a[0]) - Number(b[0]) || Number(a[1]) - Number(b[1])),
      [
        [1, 1, true],
        [1, 2, true],
      ],
    );

    // The IMDb id derived from state.video_id is persisted for later TMDB use.
    const libraries = await ctx.services.library.listLibraries(account.profileId);
    const page = await ctx.services.library.listItems(account.profileId, libraries[0]!.id, { limit: 10, offset: 0 });
    const item = page.items.find((entry) => entry.tmdbId === '999');
    assert.ok(item);
    assert.deepEqual(item.externalIds, { imdb: 'tt8888888', tmdb: '999' });
  } finally {
    await ctx.close();
  }
});

test('library items known only by TMDB id get their IMDb id filled in', async () => {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const body = url.includes('/movie/986056')
      ? { id: 986056, title: 'Thunderbolts*', external_ids: { imdb_id: 'tt20969586' } }
      : { id: 1, title: 'No IMDb', external_ids: { imdb_id: null } };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const ctx = await createTestContext({ config: { tmdbReadToken: 'test-read-token' }, fetch: fetchImpl });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const libraries = await ctx.services.library.listLibraries(account.profileId);
    const libraryId = libraries[0]!.id;
    await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie', tmdbId: '986056', title: 'Thunderbolts*', externalIds: { tmdb: '986056' },
    });
    await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie', tmdbId: '1', title: 'No IMDb', externalIds: { tmdb: '1' },
    });
    await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie', tmdbId: '603', title: 'The Matrix', externalIds: { imdb: 'tt0133093', tmdb: '603' },
    });

    const result = await ctx.services.importer.backfillImdbIds();
    assert.deepEqual(result, { checked: 2, updated: 1 });

    const page = await ctx.services.library.listItems(account.profileId, libraryId, { limit: 10, offset: 0 });
    const byId = new Map(page.items.map((item) => [item.tmdbId, item]));
    assert.deepEqual(byId.get('986056')!.externalIds, { tmdb: '986056', imdb: 'tt20969586' });
    assert.deepEqual(byId.get('1')!.externalIds, { tmdb: '1' });
    assert.equal(calls.some((url) => url.includes('/movie/603')), false);
  } finally {
    await ctx.close();
  }
});
test('Discover authenticates, filters, paginates and caches movie and series catalogs separately', async () => {
  const calls: URL[] = [];
  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token' },
    fetch: (async (input: string) => {
      calls.push(new URL(input));
      return Response.json({ total_pages: 4, results: [
        { id: 7, name: 'Example show', title: 'Example movie' }, { id: 8, adult: true },
      ] });
    }) as typeof fetch,
  });
  try {
    const { headers } = await seedAccount(ctx.services, ctx.config);
    const path = '/api/metadata/discover';
    assert.equal((await jsonRequest(ctx.app, path)).status, 401);
    for (const q of ['type=bad','genre=evil','sort=bad','page=501','years=1981','minRating=5','cap=1','catalog=limited','catalog=constructor','region=G']) {
      assert.equal((await jsonRequest(ctx.app, path+'?'+q, {headers})).status, 400);
    }
    const target = path+'?type=series&sort=rated&genre=18&page=2';
    const result = await jsonRequest(ctx.app, target, {headers});
    assert.equal(result.body.pages, 4);
    assert.equal(result.body.results.length, 1);
    assert.equal(result.body.results[0].title, 'Example show');
    assert.equal((await jsonRequest(ctx.app, target, {headers})).body.cached, true);
    assert.equal((await jsonRequest(ctx.app, path, {headers})).body.results[0].title, 'Example movie');
    assert.equal(calls.length, 2);
    assert.ok(calls[0]!.pathname.endsWith('/discover/tv'));
    assert.equal(calls[0]!.searchParams.get('with_genres'), '18');
    assert.equal(calls[0]!.searchParams.get('page'), '2');
    assert.equal(calls[0]!.searchParams.get('sort_by'), 'vote_average.desc');
    assert.equal(calls[0]!.searchParams.get('vote_count.gte'), '300');
    assert.ok(calls[1]!.pathname.endsWith('/discover/movie'));
    await jsonRequest(ctx.app,path+'?catalog=greek&minRating=7&years=1990&sort=oldest&genre=28',{headers});
    const greek=calls[2]!.searchParams;
    assert.equal(greek.get('primary_release_date.gte'),'1990-01-01');
    assert.equal(greek.get('primary_release_date.lte'),'1999-12-31');
    assert.equal(greek.get('sort_by'),'primary_release_date.asc');
    assert.equal(greek.get('vote_average.gte'),'7');
    assert.equal(greek.get('vote_count.gte'),'500');
    assert.equal(greek.get('with_original_language'),'el');
    await jsonRequest(ctx.app,path+'?type=series&catalog=service-8&region=GR&years=y2020',{headers});
    const provider=calls[3]!.searchParams;
    assert.equal(provider.get('first_air_date.gte'),'2020-01-01');
    assert.equal(provider.get('with_watch_providers'),'8');
    assert.equal(provider.get('watch_region'),'GR');
    await jsonRequest(ctx.app,path+'?type=series&catalog=trending&years=old',{headers});
    assert.ok(calls[4]!.pathname.endsWith('/trending/tv/week'));
    await jsonRequest(ctx.app,path+'?type=movie&minRating=8',{headers});
    assert.equal(calls[5]!.searchParams.get('vote_average.gte'),'8');
    assert.equal(calls[5]!.searchParams.get('vote_count.gte'),'1000');
  } finally { await ctx.close(); }
});
