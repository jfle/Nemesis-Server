import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';

test('library CRUD and item state', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const libraries = await ctx.services.library.listLibraries(account.profileId);
    assert.equal(libraries.length, 1);
    const libraryId = libraries[0]!.id;

    const item = await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie',
      tmdbId: '603',
      title: 'The Matrix',
      year: 1999,
      genres: ['Action', 'Science Fiction'],
    });
    assert.equal(item.title, 'The Matrix');
    assert.deepEqual(item.genres, ['Action', 'Science Fiction']);
    assert.equal(item.state.watched, false);
    assert.equal(item.state.noNotif, false);

    // Re-adding the same title updates instead of duplicating.
    const again = await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie',
      tmdbId: '603',
      title: 'The Matrix (1999)',
      year: 1999,
    });
    assert.equal(again.id, item.id);
    assert.equal(again.title, 'The Matrix (1999)');

    const page = await ctx.services.library.listItems(account.profileId, libraryId, { limit: 10, offset: 0 });
    assert.equal(page.total, 1);
    assert.equal(page.items[0]!.id, item.id);

    const removed = await ctx.services.library.removeItem(account.profileId, item.id);
    void removed;
    const afterRemoval = await ctx.services.library.listItems(account.profileId, libraryId, { limit: 10, offset: 0 });
    assert.equal(afterRemoval.total, 0);
  } finally {
    await ctx.close();
  }
});

test('noNotif stays a boolean across repeated state updates', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const libraryId = (await ctx.services.library.listLibraries(account.profileId))[0]!.id;
    const item = await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'series',
      tmdbId: '1396',
      title: 'Breaking Bad',
    });

    // This is the regression: the stored value is 0/1 while the API type is
    // boolean, so mixing the two used to be a type error.
    const enabled = await ctx.services.library.updateItemState(account.profileId, item.id, { noNotif: true });
    assert.equal(enabled.state.noNotif, true);
    assert.equal(typeof enabled.state.noNotif, 'boolean');

    const preserved = await ctx.services.library.updateItemState(account.profileId, item.id, { hidden: false });
    assert.equal(preserved.state.noNotif, true);

    const disabled = await ctx.services.library.updateItemState(account.profileId, item.id, { noNotif: false });
    assert.equal(disabled.state.noNotif, false);

    const note = await ctx.services.library.updateItemState(account.profileId, item.id, { note: 'Rewatch before season 3' });
    assert.equal(note.state.note, 'Rewatch before season 3');
    assert.equal(note.state.noNotif, false);
  } finally {
    await ctx.close();
  }
});

test('marking watched appends history and updates derived state', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const libraryId = (await ctx.services.library.listLibraries(account.profileId))[0]!.id;
    const item = await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie',
      tmdbId: '603',
      title: 'The Matrix',
    });

    const watched = await ctx.services.library.setItemWatched(account.profileId, item.id, true);
    assert.equal(watched.state.watched, true);

    const history = await ctx.services.history.history(account.profileId, { limit: 10, offset: 0 });
    assert.equal(history.total, 1);
    assert.equal(history.items[0]!.watched, true);
    assert.equal(history.items[0]!.source, 'manual');

    const unwatched = await ctx.services.library.setItemWatched(account.profileId, item.id, false);
    assert.equal(unwatched.state.watched, false);

    const afterUnwatch = await ctx.services.history.history(account.profileId, { limit: 10, offset: 0 });
    assert.equal(afterUnwatch.total, 1);
    assert.equal(afterUnwatch.items[0]!.watched, false);
  } finally {
    await ctx.close();
  }
});

test('episodes and seasons can be marked watched independently', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const libraryId = (await ctx.services.library.listLibraries(account.profileId))[0]!.id;
    const item = await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'series',
      tmdbId: '1396',
      title: 'Breaking Bad',
    });

    await ctx.services.library.setSeriesProgressWatched(account.profileId, item.id, {
      season: 1,
      episode: 1,
      watched: true,
    });
    await ctx.services.library.setSeriesProgressWatched(account.profileId, item.id, {
      season: 1,
      episode: 2,
      watched: true,
    });

    const detail = await ctx.services.history.mediaHistory(account.profileId, 'series', '1396');
    assert.equal(detail.targets.length, 2);
    assert.ok(detail.targets.every((target) => target.watched));

    const refreshed = await ctx.services.library.getItem(account.profileId, item.id);
    assert.equal(refreshed.state.watched, true);
  } finally {
    await ctx.close();
  }
});

test('dismissing an item hides it from continue watching', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const libraryId = (await ctx.services.library.listLibraries(account.profileId))[0]!.id;
    const item = await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie',
      tmdbId: '603',
      title: 'The Matrix',
    });

    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'movie',
      tmdbId: '603',
      eventType: 'progress',
      positionSeconds: 600,
      durationSeconds: 8160,
    });

    const before = await ctx.services.history.continueWatching(account.profileId, 10);
    assert.equal(before.length, 1);
    assert.ok(before[0]!.progress !== null && before[0]!.progress < 0.1);

    const dismissed = await ctx.services.library.dismissItem(account.profileId, item.id, true);
    assert.equal(dismissed.state.dismissed, true);

    const after = await ctx.services.history.continueWatching(account.profileId, 10);
    assert.equal(after.length, 0);
  } finally {
    await ctx.close();
  }
});

test('library HTTP routes enforce auth and validation', async () => {
  const ctx = await createTestContext();
  try {
    const unauthorized = await jsonRequest(ctx.app, '/api/libraries');
    assert.equal(unauthorized.status, 401);

    const account = await seedAccount(ctx.services, ctx.config);

    const missingTitle = await jsonRequest(ctx.app, '/api/library/items', {
      method: 'POST',
      headers: account.headers,
      body: { mediaType: 'movie', tmdbId: '603' },
    });
    // No route at /api/library/items without a library; still a clean 404.
    assert.equal(missingTitle.status, 404);

    const libraries = await jsonRequest(ctx.app, '/api/libraries', { headers: account.headers });
    assert.equal(libraries.status, 200);
    const libraryId = libraries.body.libraries[0].id;

    const created = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items`, {
      method: 'POST',
      headers: account.headers,
      body: { mediaType: 'movie', tmdbId: '603', title: 'The Matrix' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const itemId = created.body.item.id;
    const state = await jsonRequest(ctx.app, `/api/library/items/${itemId}/state`, {
      method: 'PATCH',
      headers: account.headers,
      body: { noNotif: true, hidden: false },
    });
    assert.equal(state.status, 200);
    assert.equal(state.body.item.state.noNotif, true);

    const watched = await jsonRequest(ctx.app, `/api/library/items/${itemId}/watched`, {
      method: 'POST',
      headers: account.headers,
      body: {},
    });
    assert.equal(watched.status, 200);
    assert.equal(watched.body.item.state.watched, true);

    const history = await jsonRequest(ctx.app, '/api/history', { headers: account.headers });
    assert.equal(history.status, 200);
    assert.equal(history.body.total, 1);

    const invalidType = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items`, {
      method: 'POST',
      headers: account.headers,
      body: { mediaType: 'book', tmdbId: '1', title: 'Nope' },
    });
    assert.equal(invalidType.status, 400);
    assert.equal(invalidType.body.error.code, 'bad_request');
  } finally {
    await ctx.close();
  }
});
