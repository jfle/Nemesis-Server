import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';

test('ratings upsert, round to half stars, and can be removed', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);

    const rating = await ctx.services.ratings.setRating(
      account.profileId,
      { mediaType: 'movie', tmdbId: '603' },
      8.3,
    );
    assert.equal(rating.rating, 8.5);

    const updated = await ctx.services.ratings.setRating(
      account.profileId,
      { mediaType: 'movie', tmdbId: '603' },
      9,
    );
    assert.equal(updated.rating, 9);

    const list = await ctx.services.ratings.listRatings(account.profileId, { limit: 10, offset: 0 });
    assert.equal(list.total, 1);
    assert.equal(list.items[0]!.rating, 9);

    const episodeRating = await ctx.services.ratings.setRating(
      account.profileId,
      { mediaType: 'series', tmdbId: '1396', season: 1, episode: 1 },
      7,
    );
    assert.equal(episodeRating.season, 1);
    assert.equal(episodeRating.episode, 1);

    const seriesListing = await ctx.services.ratings.listRatings(account.profileId, {
      mediaType: 'series',
      limit: 10,
      offset: 0,
    });
    assert.equal(seriesListing.total, 1);

    const removed = await ctx.services.ratings.removeRating(account.profileId, { mediaType: 'movie', tmdbId: '603' });
    assert.equal(removed, true);
    const afterRemoval = await ctx.services.ratings.listRatings(account.profileId, { limit: 10, offset: 0 });
    assert.equal(afterRemoval.total, 1);

    await assert.rejects(
      ctx.services.ratings.setRating(account.profileId, { mediaType: 'movie', tmdbId: '603' }, 11),
      /between 0.5 and 10/,
    );
  } finally {
    await ctx.close();
  }
});

test('favorites are idempotent and listable', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);

    await ctx.services.ratings.addFavorite(account.profileId, { mediaType: 'movie', tmdbId: '603' });
    await ctx.services.ratings.addFavorite(account.profileId, { mediaType: 'movie', tmdbId: '603' });

    assert.equal(await ctx.services.ratings.isFavorite(account.profileId, { mediaType: 'movie', tmdbId: '603' }), true);

    const favorites = await ctx.services.ratings.listFavorites(account.profileId, { limit: 10, offset: 0 });
    assert.equal(favorites.total, 1);

    const removed = await ctx.services.ratings.removeFavorite(account.profileId, { mediaType: 'movie', tmdbId: '603' });
    assert.equal(removed, true);
    assert.equal(await ctx.services.ratings.isFavorite(account.profileId, { mediaType: 'movie', tmdbId: '603' }), false);
  } finally {
    await ctx.close();
  }
});

test('lists support add, reorder and remove', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const list = await ctx.services.lists.createList(account.profileId, { name: 'Weekend' });
    assert.equal(list.name, 'Weekend');

    await ctx.services.lists.addItem(account.profileId, list.id, { mediaType: 'movie', tmdbId: '603', title: 'The Matrix' });
    await ctx.services.lists.addItem(account.profileId, list.id, { mediaType: 'movie', tmdbId: '604', title: 'Reloaded' });
    await ctx.services.lists.addItem(account.profileId, list.id, { mediaType: 'movie', tmdbId: '605', title: 'Revolutions' });

    await assert.rejects(
      ctx.services.lists.addItem(account.profileId, list.id, { mediaType: 'movie', tmdbId: '603' }),
      /already in this list/,
    );

    const before = await ctx.services.lists.getList(account.profileId, list.id, true);
    assert.deepEqual(before.items.map((item) => item.tmdbId), ['603', '604', '605']);

    const reordered = await ctx.services.lists.moveItem(account.profileId, list.id, { mediaType: 'movie', tmdbId: '605' }, 0);
    assert.deepEqual(reordered.map((item) => item.tmdbId), ['605', '603', '604']);

    await ctx.services.lists.removeItem(account.profileId, list.id, { mediaType: 'movie', tmdbId: '603' });
    const after = await ctx.services.lists.getList(account.profileId, list.id, true);
    assert.deepEqual(after.items.map((item) => item.tmdbId), ['605', '604']);

    const system = (await ctx.services.lists.listLists(account.profileId)).find((entry) => entry.isSystem);
    assert.ok(system);
    await assert.rejects(ctx.services.lists.deleteList(account.profileId, system.id), /System lists/);
  } finally {
    await ctx.close();
  }
});

test('list and rating HTTP routes work end to end', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);

    const created = await jsonRequest(ctx.app, '/api/lists', {
      method: 'POST',
      headers: account.headers,
      body: { name: 'Sci-Fi' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const listId = created.body.list.id;

    const added = await jsonRequest(ctx.app, `/api/lists/${listId}/items`, {
      method: 'POST',
      headers: account.headers,
      body: { mediaType: 'movie', tmdbId: '603', title: 'The Matrix' },
    });
    assert.equal(added.status, 201);

    const detail = await jsonRequest(ctx.app, `/api/lists/${listId}`, { headers: account.headers });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.list.items.length, 1);

    const rated = await jsonRequest(ctx.app, '/api/ratings', {
      method: 'PUT',
      headers: account.headers,
      body: { mediaType: 'movie', tmdbId: '603', rating: 9 },
    });
    assert.equal(rated.status, 200, JSON.stringify(rated.body));
    assert.equal(rated.body.rating.rating, 9);

    const favorites = await jsonRequest(ctx.app, '/api/favorites', {
      method: 'PUT',
      headers: account.headers,
      body: { mediaType: 'movie', tmdbId: '603' },
    });
    assert.equal(favorites.status, 201);

    const removed = await jsonRequest(ctx.app, `/api/lists/${listId}/items/movie/603`, {
      method: 'DELETE',
      headers: account.headers,
    });
    assert.equal(removed.status, 204);
  } finally {
    await ctx.close();
  }
});
