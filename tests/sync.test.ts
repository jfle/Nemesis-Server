import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, seedAccount } from './helpers.js';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('library sync returns everything first and only changes afterwards', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const libraryId = (await ctx.services.library.listLibraries(account.profileId))[0]!.id;
    const movie = await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie', tmdbId: '603', title: 'The Matrix', year: 1999, externalIds: { imdb: 'tt0133093' },
    });
    const series = await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'series', tmdbId: '1396', title: 'Breaking Bad', externalIds: { imdb: 'tt0903747' },
    });
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'series', tmdbId: '1396', season: 1, episode: 1, eventType: 'progress',
      positionSeconds: 600, durationSeconds: 3000, source: 'player',
    });

    const full = await (await ctx.app.request('/api/sync/library', { headers: account.headers })).json() as any;
    assert.equal(full.libraryId, libraryId);
    assert.equal(full.full, true);
    assert.equal(full.items.length, 2);
    assert.equal(full.history.length, 1);
    assert.ok(full.history[0].playheadSeconds === 600);
    assert.ok(full.continueWatching.length === 1);
    assert.ok(full.cursor);

    await pause(5);
    // Change one item, remove another, add a new viewing event.
    const added = await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie', tmdbId: 'tt0137523', title: 'Fight Club', externalIds: { imdb: 'tt0137523' },
    });
    await ctx.services.library.removeItem(account.profileId, movie.id);
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'movie', tmdbId: 'tt0137523', eventType: 'progress',
      positionSeconds: 120, durationSeconds: 6000, source: 'player',
    });

    const delta = await (await ctx.app.request(`/api/sync/library?since=${encodeURIComponent(full.cursor)}`, {
      headers: account.headers,
    })).json() as any;
    assert.equal(delta.full, false);
    assert.deepEqual(delta.items.map((item: any) => item.id), [added.id]);
    assert.deepEqual(delta.removed.map((item: any) => item.tmdbId), ['603']);
    assert.equal(delta.history.length, 1);
    assert.equal(delta.history[0].tmdbId, 'tt0137523');
    assert.equal(delta.continueWatching.length, 2);

    await pause(5);
    const empty = await (await ctx.app.request(`/api/sync/library?since=${encodeURIComponent(delta.cursor)}`, {
      headers: account.headers,
    })).json() as any;
    assert.equal(empty.items.length, 0);
    assert.equal(empty.removed.length, 0);
    assert.equal(empty.history.length, 0);
    assert.equal(empty.continueWatching.length, 2); // unchanged snapshot is still current
    assert.notEqual(empty.cursor, delta.cursor);
    void series;
  } finally {
    await ctx.close();
  }
});

test('library sync rejects a bad cursor', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const response = await ctx.app.request('/api/sync/library?since=not-a-date', { headers: account.headers });
    assert.equal(response.status, 400);
  } finally {
    await ctx.close();
  }
});
