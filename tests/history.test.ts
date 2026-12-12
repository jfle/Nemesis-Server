import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, seedAccount } from './helpers.js';

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

test('history aggregates the latest event per target and counts plays', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);

    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'movie',
      tmdbId: '603',
      eventType: 'progress',
      positionSeconds: 1200,
      durationSeconds: 8160,
      occurredAt: minutesAgo(30),
    });
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'movie',
      tmdbId: '603',
      eventType: 'finish',
      positionSeconds: 8160,
      durationSeconds: 8160,
      occurredAt: minutesAgo(10),
    });

    const page = await ctx.services.history.history(account.profileId, { limit: 10, offset: 0 });
    assert.equal(page.total, 1);
    const entry = page.items[0]!;
    assert.equal(entry.eventType, 'finish');
    assert.equal(entry.watched, true);
    assert.equal(entry.plays, 2);
    assert.equal(entry.progress, 1);

    const filtered = await ctx.services.history.history(account.profileId, {
      limit: 10,
      offset: 0,
      watched: true,
    });
    assert.equal(filtered.total, 1);

    const notWatched = await ctx.services.history.history(account.profileId, {
      limit: 10,
      offset: 0,
      watched: false,
    });
    assert.equal(notWatched.total, 0);
  } finally {
    await ctx.close();
  }
});

test('continue watching keeps one row per series and respects progress', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);

    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'series',
      tmdbId: '1396',
      season: 1,
      episode: 1,
      eventType: 'progress',
      positionSeconds: 1000,
      durationSeconds: 2880,
      occurredAt: minutesAgo(120),
    });
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'series',
      tmdbId: '1396',
      season: 1,
      episode: 2,
      eventType: 'progress',
      positionSeconds: 500,
      durationSeconds: 2880,
      occurredAt: minutesAgo(30),
    });
    // Nearly finished: should not appear in continue watching.
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'movie',
      tmdbId: '999',
      eventType: 'progress',
      positionSeconds: 8000,
      durationSeconds: 8160,
      occurredAt: minutesAgo(20),
    });

    const items = await ctx.services.history.continueWatching(account.profileId, 10);
    assert.equal(items.length, 1);
    assert.equal(items[0]!.tmdbId, '1396');
    assert.equal(items[0]!.episode, 2);
    assert.ok(items[0]!.progress !== null && items[0]!.progress < 0.2);
  } finally {
    await ctx.close();
  }
});

test('finishing a title removes it from continue watching', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const session = await ctx.services.history.startSession(account.profileId, {
      mediaType: 'movie',
      tmdbId: '603',
      positionSeconds: 0,
    });

    const ended = await ctx.services.history.endSession(account.profileId, session.session.id, {
      positionSeconds: 8160,
      durationSeconds: 8160,
      finished: true,
    });
    assert.equal(ended.session.finished, true);
    assert.ok(ended.session.endedAt);

    const continueWatching = await ctx.services.history.continueWatching(account.profileId, 10);
    assert.equal(continueWatching.length, 0);

    const page = await ctx.services.history.history(account.profileId, { limit: 10, offset: 0 });
    assert.equal(page.total, 1);
    assert.equal(page.items[0]!.watched, true);
  } finally {
    await ctx.close();
  }
});

test('viewing_events is append-only at the database level', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'movie',
      tmdbId: '603',
      eventType: 'watched',
    });

    await assert.rejects(
      () => ctx.db.execute("UPDATE viewing_events SET event_type = 'unwatched'"),
      /append-only/,
    );
    await assert.rejects(() => ctx.db.execute('DELETE FROM viewing_events'), /append-only/);

    const rows = await ctx.db.query<{ count: number }>('SELECT COUNT(*) AS count FROM viewing_events');
    assert.equal(Number(rows[0]!.count), 1);
  } finally {
    await ctx.close();
  }
});

test('stats summarise watched time and activity', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'movie',
      tmdbId: '603',
      eventType: 'watched',
      positionSeconds: 8160,
      durationSeconds: 8160,
      occurredAt: minutesAgo(90),
    });
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'series',
      tmdbId: '1396',
      season: 2,
      episode: 5,
      eventType: 'watched',
      positionSeconds: 2880,
      durationSeconds: 2880,
      occurredAt: minutesAgo(60),
    });

    const stats = await ctx.services.history.stats(account.profileId, 30);
    assert.equal(stats.totals.events, 2);
    assert.equal(stats.totals.targets, 2);
    assert.equal(stats.totals.watchedTargets, 2);
    assert.equal(stats.totals.movieTargets, 1);
    assert.equal(stats.totals.seriesTargets, 1);
    assert.ok(stats.totals.watchedMinutes > 180);
    assert.equal(stats.topTitles.length, 2);
    assert.ok(stats.activity.length >= 1);
  } finally {
    await ctx.close();
  }
});

test('HTTP history endpoints paginate and filter', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    for (let index = 1; index <= 3; index += 1) {
      await ctx.services.history.appendEvent(account.profileId, {
        mediaType: 'movie',
        tmdbId: String(600 + index),
        eventType: 'watched',
        occurredAt: minutesAgo(index * 10),
      });
    }
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'series',
      tmdbId: '1396',
      season: 1,
      episode: 1,
      eventType: 'progress',
      positionSeconds: 100,
      durationSeconds: 2880,
      occurredAt: minutesAgo(5),
    });

    const { jsonRequest } = await import('./helpers.js');
    const page = await jsonRequest(ctx.app, '/api/history?limit=2&offset=1', { headers: account.headers });
    assert.equal(page.status, 200);
    assert.equal(page.body.total, 4);
    assert.equal(page.body.items.length, 2);
    assert.equal(page.body.hasMore, true);

    const movies = await jsonRequest(ctx.app, '/api/history?mediaType=movie', { headers: account.headers });
    assert.equal(movies.status, 200);
    assert.equal(movies.body.total, 3);

    const continueWatching = await jsonRequest(ctx.app, '/api/history/continue-watching', {
      headers: account.headers,
    });
    assert.equal(continueWatching.status, 200);
    assert.equal(continueWatching.body.items.length, 1);

    const stats = await jsonRequest(ctx.app, '/api/history/stats', { headers: account.headers });
    assert.equal(stats.status, 200);
    assert.equal(stats.body.totals.events, 4);

    const badFilter = await jsonRequest(ctx.app, '/api/history?since=not-a-date', { headers: account.headers });
    assert.equal(badFilter.status, 400);
  } finally {
    await ctx.close();
  }
});
