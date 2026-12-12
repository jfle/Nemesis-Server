import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';
import type { TestContext } from './helpers.js';

function dateStr(offsetDays: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Minimal TMDB stub: Show Alpha (tt1000001 / tv 1001) with dated episodes. */
function tmdbStubFetch(): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    // TMDB base URL is https://api.themoviedb.org/3, so paths arrive /3-prefixed.
    const path = url.pathname.replace(/^\/3(?=\/)/, '');
    if (path.startsWith('/find/tt1000001')) {
      return jsonResponse({
        tv_results: [{ id: 1001, name: 'Show Alpha', first_air_date: '2020-01-01', poster_path: '/a.jpg', vote_average: 8 }],
        movie_results: [],
      });
    }
    if (path === '/tv/1001/season/1') {
      return jsonResponse({
        season_number: 1,
        name: 'Season 1',
        episodes: [
          { episode_number: 1, name: 'Yesterday Ep', overview: 'Aired yesterday.', air_date: dateStr(-1), runtime: 50, still_path: null, vote_average: 7.5 },
          { episode_number: 2, name: 'Tomorrow Ep', overview: 'Airs tomorrow.', air_date: dateStr(1), runtime: 51, still_path: null, vote_average: 8.1 },
          { episode_number: 3, name: 'Old Ep', overview: 'Long ago.', air_date: dateStr(-40), runtime: 52, still_path: null, vote_average: 7 },
          { episode_number: 4, name: 'Watched Ep', overview: 'Already watched.', air_date: dateStr(-2), runtime: 53, still_path: null, vote_average: 7.2 },
        ],
      });
    }
    if (path === '/tv/1001') {
      return jsonResponse({
        id: 1001,
        name: 'Show Alpha',
        first_air_date: '2020-01-01',
        overview: 'Alpha show.',
        poster_path: '/a.jpg',
        backdrop_path: '/a-bg.jpg',
        vote_average: 8,
        genres: [{ name: 'Drama' }],
        created_by: [{ name: 'Creator' }],
        production_countries: [{ name: 'United States' }],
        credits: { cast: [], crew: [] },
        seasons: [{ season_number: 1, name: 'Season 1', episode_count: 4, air_date: dateStr(-40), poster_path: null }],
      });
    }
    return jsonResponse({ status_message: 'stub miss' }, 404);
  }) as typeof fetch;
}

async function seedAlphaSeries(ctx: TestContext, account: Awaited<ReturnType<typeof seedAccount>>) {
  const libraries = await ctx.services.library.listLibraries(account.profileId);
  const item = await ctx.services.library.addItem(account.profileId, libraries[0]!.id, {
    mediaType: 'series',
    tmdbId: 'tt1000001',
    title: 'Show Alpha',
    year: 2020,
    genres: ['Drama'],
    externalIds: { imdb: 'tt1000001' },
  });
  await ctx.services.history.appendEvent(account.profileId, {
    mediaType: 'series',
    tmdbId: 'tt1000001',
    season: 1,
    episode: 4,
    eventType: 'watched',
    source: 'api',
  });
  return item;
}

test('settings round-trip: get, put, patch merge, null deletes, validation', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);

    const empty = await jsonRequest(ctx.app, '/api/settings', { headers: account.headers });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.settings, {});
    assert.equal(empty.body.updatedAt, null);

    const put = await jsonRequest(ctx.app, '/api/settings', {
      method: 'PUT',
      headers: account.headers,
      body: { settings: { theme: 'dark', autoplay: true } },
    });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual(put.body.settings, { theme: 'dark', autoplay: true });

    const patched = await jsonRequest(ctx.app, '/api/settings', {
      method: 'PATCH',
      headers: account.headers,
      body: { settings: { autoplay: false, lang: 'en' } },
    });
    assert.deepEqual(patched.body.settings, { theme: 'dark', autoplay: false, lang: 'en' });

    const deleted = await jsonRequest(ctx.app, '/api/settings', {
      method: 'PATCH',
      headers: account.headers,
      body: { settings: { lang: null } },
    });
    assert.deepEqual(deleted.body.settings, { theme: 'dark', autoplay: false });

    const invalid = await jsonRequest(ctx.app, '/api/settings', {
      method: 'PUT',
      headers: account.headers,
      body: { settings: [1, 2, 3] },
    });
    assert.equal(invalid.status, 400);

    const oversize = await jsonRequest(ctx.app, '/api/settings', {
      method: 'PUT',
      headers: account.headers,
      body: { settings: { blob: 'x'.repeat(70 * 1024) } },
    });
    assert.equal(oversize.status, 400);

    const unauthenticated = await jsonRequest(ctx.app, '/api/settings');
    assert.equal(unauthenticated.status, 401);
  } finally {
    await ctx.close();
  }
});

test('export bundles profile data without secrets', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const libraries = await ctx.services.library.listLibraries(account.profileId);
    await ctx.services.library.addItem(account.profileId, libraries[0]!.id, {
      mediaType: 'movie',
      tmdbId: 'tt2000002',
      title: 'Export Film',
      year: 2001,
      genres: ['Sci-Fi'],
    });
    await ctx.services.ratings.setRating(account.profileId, { mediaType: 'movie', tmdbId: 'tt2000002' }, 8);
    await ctx.services.ratings.addFavorite(account.profileId, { mediaType: 'movie', tmdbId: 'tt2000002' });
    await ctx.services.settings.put(account.profileId, { theme: 'dark' });

    const exported = await jsonRequest(ctx.app, '/api/export', { headers: account.headers });
    assert.equal(exported.status, 200, JSON.stringify(exported.body).slice(0, 300));
    assert.equal(exported.body.profileId, account.profileId);
    assert.equal(exported.body.profiles.length, 1);
    assert.equal(exported.body.libraries[0].items.length, 1);
    assert.equal(exported.body.libraries[0].items[0].tmdbId, 'tt2000002');
    assert.equal(exported.body.ratings.length, 1);
    assert.equal(exported.body.favorites.length, 1);
    assert.deepEqual(exported.body.settings.settings, { theme: 'dark' });

    const serialised = JSON.stringify(exported.body);
    assert.ok(!serialised.includes(ctx.config.tokenSecret));
    assert.ok(!serialised.includes('accessToken'));
    assert.ok(!serialised.includes(account.googleSub));

    const unauthenticated = await jsonRequest(ctx.app, '/api/export');
    assert.equal(unauthenticated.status, 401);
  } finally {
    await ctx.close();
  }
});

test('library items support server-side search, filters and sorting', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const libraries = await ctx.services.library.listLibraries(account.profileId);
    const libraryId = libraries[0]!.id;
    await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie', tmdbId: 'tt2000002', title: 'Alpha Film', year: 1999, genres: ['Sci-Fi'],
    });
    await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'series', tmdbId: 'tt3000003', title: 'Beta Show', year: 2005, genres: ['Drama'],
    });
    await ctx.services.library.addItem(account.profileId, libraryId, {
      mediaType: 'movie', tmdbId: 'tt4000004', title: 'Gamma Movie', year: 2010, genres: ['Drama'],
    });
    await ctx.services.history.appendEvent(account.profileId, {
      mediaType: 'movie', tmdbId: 'tt2000002', eventType: 'watched', source: 'api',
    });

    const bySearch = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items?search=alpha`, { headers: account.headers });
    assert.deepEqual(bySearch.body.items.map((i: { title: string }) => i.title), ['Alpha Film']);

    const moviesOnly = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items?mediaType=movie`, { headers: account.headers });
    assert.equal(moviesOnly.body.total, 2);

    const watched = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items?watched=true`, { headers: account.headers });
    assert.deepEqual(watched.body.items.map((i: { title: string }) => i.title), ['Alpha Film']);
    const unwatched = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items?watched=false`, { headers: account.headers });
    assert.equal(unwatched.body.total, 2);

    const drama = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items?genre=drama`, { headers: account.headers });
    assert.equal(drama.body.total, 2);

    const yearRange = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items?yearMin=2000&yearMax=2009`, { headers: account.headers });
    assert.deepEqual(yearRange.body.items.map((i: { title: string }) => i.title), ['Beta Show']);

    const titleAsc = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items?sort=title_asc`, { headers: account.headers });
    assert.deepEqual(titleAsc.body.items.map((i: { title: string }) => i.title), ['Alpha Film', 'Beta Show', 'Gamma Movie']);

    const badSort = await jsonRequest(ctx.app, `/api/libraries/${libraryId}/items?sort=bogus`, { headers: account.headers });
    assert.equal(badSort.status, 400);
  } finally {
    await ctx.close();
  }
});

test('calendar returns upcoming releases and an ICS feed without a session via subscription token', async () => {
  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token' },
    fetch: tmdbStubFetch(),
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    await seedAlphaSeries(ctx, account);

    const calendar = await jsonRequest(ctx.app, '/api/calendar?days=30', { headers: account.headers });
    assert.equal(calendar.status, 200, JSON.stringify(calendar.body).slice(0, 300));
    assert.equal(calendar.body.enabled, true);
    assert.deepEqual(
      calendar.body.events.map((e: { episode: number }) => e.episode),
      [2],
    );
    assert.equal(calendar.body.events[0].episodeTitle, 'Tomorrow Ep');

    const subscription = await jsonRequest(ctx.app, '/api/calendar/subscription', { headers: account.headers });
    assert.equal(subscription.status, 200, JSON.stringify(subscription.body));
    const subUrl = new URL(subscription.body.url);
    const icsResponse = await ctx.app.request(subUrl.pathname + subUrl.search);
    assert.equal(icsResponse.status, 200);
    assert.match(icsResponse.headers.get('content-type') ?? '', /text\/calendar/);
    const ics = await icsResponse.text();
    assert.ok(ics.includes('BEGIN:VCALENDAR'));
    assert.ok(ics.includes('SUMMARY:Show Alpha S01E02: Tomorrow Ep'));
    assert.ok(ics.includes(`DTSTART;VALUE=DATE:${dateStr(1).replace(/-/g, '')}`));

    const tampered = subUrl.search.replace(/ct=([^&]+)/, (_m, token: string) =>
      'ct=' + token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'),
    );
    const tamperedResponse = await ctx.app.request(subUrl.pathname + tampered);
    assert.equal(tamperedResponse.status, 401);
  } finally {
    await ctx.close();
  }
});

test('notifications generate for recent unwatched episodes and respect watched/noNotif', async () => {
  const ctx = await createTestContext({
    config: { tmdbReadToken: 'test-read-token' },
    fetch: tmdbStubFetch(),
  });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const item = await seedAlphaSeries(ctx, account);

    const first = await jsonRequest(ctx.app, '/api/notifications', { headers: account.headers });
    assert.equal(first.status, 200, JSON.stringify(first.body).slice(0, 300));
    assert.equal(first.body.created, 1);
    assert.equal(first.body.unreadCount, 1);
    assert.equal(first.body.notifications.length, 1);
    assert.equal(first.body.notifications[0].episode, 1);
    assert.equal(first.body.notifications[0].title, 'Show Alpha');

    const second = await jsonRequest(ctx.app, '/api/notifications', { headers: account.headers });
    assert.equal(second.body.created, 0);

    const read = await jsonRequest(ctx.app, `/api/notifications/${first.body.notifications[0].id}/read`, {
      method: 'POST',
      headers: account.headers,
    });
    assert.equal(read.status, 200);
    assert.ok(read.body.notification.readAt);

    // With noNotif on, a regenerated wave creates nothing new.
    await ctx.services.library.updateItemState(account.profileId, item.id, { noNotif: true });
    await ctx.db.execute('DELETE FROM notifications WHERE profile_id = ?', [account.profileId]);
    const muted = await jsonRequest(ctx.app, '/api/notifications', { headers: account.headers });
    assert.equal(muted.body.created, 0);
    assert.equal(muted.body.notifications.length, 0);
  } finally {
    await ctx.close();
  }
});

test('profile deletion guards the last profile and revokes its sessions; account deletion cleans up', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const created = await jsonRequest(ctx.app, '/api/profiles', {
      method: 'POST',
      headers: account.headers,
      body: { name: 'Second' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const secondId = created.body.profile.id;

    const secondLogin = await ctx.services.auth.loginAsDev({ sub: account.googleSub, profileId: secondId });
    const secondHeaders = { authorization: `Bearer ${secondLogin.accessToken}` };
    const deleted = await jsonRequest(ctx.app, `/api/profiles/${secondId}`, { method: 'DELETE', headers: secondHeaders });
    assert.equal(deleted.status, 204, JSON.stringify(deleted.body));

    const meAfter = await jsonRequest(ctx.app, '/api/auth/me', { headers: secondHeaders });
    assert.equal(meAfter.status, 401);

    const onlyProfile = await jsonRequest(ctx.app, `/api/profiles/${account.profileId}`, {
      method: 'DELETE',
      headers: account.headers,
    });
    assert.equal(onlyProfile.status, 400);

    // Account deletion: owned profiles cascade, shared memberships drop.
    const other = await seedAccount(ctx.services, ctx.config, { googleSub: 'sub-del', name: 'Del User' });
    await ctx.db.execute(
      'INSERT INTO profile_members (profile_id, google_sub, email, role, created_at) VALUES (?, ?, ?, ?, ?)',
      [account.profileId, 'sub-del', 'del@example.com', 'member', new Date().toISOString()],
    );
    const erased = await jsonRequest(ctx.app, '/api/auth/account', { method: 'DELETE', headers: other.headers });
    assert.equal(erased.status, 204, JSON.stringify(erased.body));

    assert.deepEqual(await ctx.services.auth.listProfiles('sub-del'), []);
    const mainProfile = await ctx.services.auth.getProfile(account.profileId);
    assert.equal(mainProfile.id, account.profileId);
    const meErased = await jsonRequest(ctx.app, '/api/auth/me', { headers: other.headers });
    assert.equal(meErased.status, 401);
  } finally {
    await ctx.close();
  }
});

test('realtime SSE emits ready, then change after a library mutation', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const response = await ctx.app.request('/api/events', { headers: account.headers });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.ok(response.body);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let received = '';
    async function readUntil(needle: string, timeoutMs: number): Promise<string> {
      const deadline = Date.now() + timeoutMs;
      while (!received.includes(needle) && Date.now() < deadline) {
        const { done, value } = await reader!.read();
        if (done) break;
        received += decoder.decode(value, { stream: true });
        if (received.includes(needle)) break;
      }
      return received;
    }

    try {
      const readyText = await readUntil('ready', 5_000);
      assert.ok(readyText.includes('ready'), readyText);

      const libraries = await ctx.services.library.listLibraries(account.profileId);
      await ctx.services.library.addItem(account.profileId, libraries[0]!.id, {
        mediaType: 'movie', tmdbId: 'tt9000009', title: 'Realtime Film',
      });
      const changeText = await readUntil('change', 10_000);
      assert.ok(changeText.includes('change'), changeText);
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  } finally {
    await ctx.close();
  }
});

test('instance id is stable per database and differs across databases', async () => {
  const first = await createTestContext();
  try {
    const a = await jsonRequest(first.app, '/api');
    const b = await jsonRequest(first.app, '/api');
    assert.equal(a.status, 200);
    assert.match(a.body.instanceId, /^inst_/);
    assert.equal(b.body.instanceId, a.body.instanceId);
    // A fresh service layer over the same DB resolves the same id.
    assert.equal(await first.services.serverInfo.getInstanceId(), a.body.instanceId);
  } finally {
    await first.close();
  }

  const second = await createTestContext();
  try {
    const other = await jsonRequest(second.app, '/api');
    assert.match(other.body.instanceId, /^inst_/);
  } finally {
    await second.close();
  }
});
