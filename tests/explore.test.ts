import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';
import type { AiService } from '../src/ai/service.js';
import { ExploreService, readFilters } from '../src/explore/service.js';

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

test('The AI chooses among unwatched titles, sees the taste of the profile and cannot add a title', async () => {
  const ctx = await createTestContext({ config: { tmdbReadToken: 'test-read-token' }, fetch: tmdb([]) });
  try {
    const me = await seedAccount(ctx.services, ctx.config);
    const prompts: string[] = [];
    const ai = { complete: async (_: string, prompt: string) => {
      prompts.push(prompt);
      if (prompt.startsWith('Turn')) return '{"type":"all"}';
      const list = JSON.parse(prompt.slice(prompt.lastIndexOf('List: ') + 6)) as Array<{ n: number; title: string }>;
      return JSON.stringify({ picks: [{ n: 999, why: 'invented' }, { n: list.find((x) => x.title === 'Robbery')!.n, why: 'Like Heist' }] });
    } } as unknown as AiService;
    const explore = new ExploreService(ctx.services.db, ctx.services.metadata, ai);
    await explore.setFeedback(me.profileId, 'movie', '1', 'like');
    await explore.setFeedback(me.profileId, 'movie', '3', 'dislike');
    const out = await explore.ask(me.profileId, 'Choose for me', AbortSignal.timeout(5000), { type: 'movie', personal: true });
    assert.equal(out.ai, true);
    assert.deepEqual([out.results[0]!.title, out.results[0]!.why!.note], ['Robbery', 'Like Heist']);
    assert.ok(!out.results.some((x) => ['Heist', 'Haunted'].includes(x.title)));
    assert.equal(prompts.length, 1); // The generic button needs ranking only, not filter extraction.
    assert.match(prompts[0]!, /"enjoyed":\["Heist"\],"refused":\["Haunted"\]/);

    // Without an AI answer the button still gives suggestions from the history.
    const off = await new ExploreService(ctx.services.db, ctx.services.metadata, null).ask(me.profileId, 'Choose for me', AbortSignal.timeout(5000), { personal: true });
    assert.equal(off.ai, false);
    assert.ok(off.results.some((x) => x.title === 'Getaway'));
  } finally { await ctx.close(); }
});

test('The taste panel names the actors seen most in a style, and one of several people is enough', async () => {
  const calls: URL[] = [];
  const ctx = await createTestContext({ config: { tmdbReadToken: 'test-read-token' }, fetch: tmdb(calls) });
  try {
    const me = await seedAccount(ctx.services, ctx.config);
    const explore = new ExploreService(ctx.services.db, ctx.services.metadata, null);
    for (const id of ['1', '2', '4']) await explore.setFeedback(me.profileId, 'movie', id, 'like');
    await explore.setFeedback(me.profileId, 'movie', '3', 'dislike');
    const { taste } = await explore.home(me.profileId, 'movie');
    assert.deepEqual(taste.styles.map((s) => [s.id, s.titles]), [['crime', 3]]); // two thrillers are too few, a refused title does not count
    assert.deepEqual(taste.styles[0]!.people.map((p) => [p.name, p.titles.length]), [['Lead Actor', 3]]);

    const people = [{ id: 50, name: 'A' }, { id: 51, name: 'B' }];
    await explore.search(me.profileId, readFilters({ type: 'movie', people, anyPerson: true }), 1);
    await explore.search(me.profileId, readFilters({ type: 'movie', people }), 1);
    assert.deepEqual(calls.map((u) => u.searchParams.get('with_people')).filter(Boolean).filter((x) => x!.includes('51')), ['50|51', '50,51']);
  } finally { await ctx.close(); }
});
async function play(db: import('../src/db/types.js').Database, profile: string, id: number, event = 'watched') {
  const at = new Date().toISOString();
  await db.execute(`INSERT INTO viewing_events (id,profile_id,media_type,tmdb_id,event_type,occurred_at,recorded_at)
    VALUES (?,?,'movie',?,?,?,?)`, [String(id), profile, String(id), event, at, at]);
}

test('Playback starts exclude titles without training; warm profiles react to viewing and feedback', async () => {
  const ctx = await createTestContext({ config: { tmdbReadToken: 'test' }, fetch: tmdb([]) });
  try {
    const { profileId: id } = await seedAccount(ctx.services, ctx.config);
    const service = new ExploreService(ctx.services.db, ctx.services.metadata, null);
    const page = () => service.home(id, 'movie');
    const titles = async () => { const h = await page(); return [h.hero, ...h.rows.flatMap(r => r.items)].map(c => c?.title); };
    await play(ctx.services.db, id, 1, 'start');
    assert.equal((await page()).history, 'none');
    assert.ok(!(await titles()).includes('Heist'));
    await play(ctx.services.db, id, 2);
    assert.ok(!(await titles()).includes('Getaway'));
    await new ExploreService(ctx.services.db, ctx.services.metadata, null).setFeedback(id, 'movie', '3', 'dislike');
    assert.ok(!(await titles()).includes('Haunted'));
    assert.ok((await titles()).includes('Robbery'));
  } finally { await ctx.close(); }
});
test('Home and personal asks use descriptions, restrict language, and refresh ranked catalog without hiding explicit searches', async () => {
  const foreign = { ...movie(5, 'Other', [80]), original_language: 'hi', origin_country: ['IN'] };
  const fresh = movie(6, 'New arrival', [18]);
  let released = false;
  const fetcher = tmdb([]);
  const ctx = await createTestContext({ config: { tmdbReadToken: 'test' }, fetch: async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/discover/movie')) return Response.json({ total_pages: 1, results: [...TITLES, foreign, ...(released ? [fresh] : [])] });
    if (path.endsWith('/search/movie')) return Response.json({ total_pages: 1, results: [foreign] });
    for (const film of [foreign, fresh]) if (path.endsWith('/movie/' + film.id)) return Response.json({ ...film, imdb_id: 'tt000000' + film.id });
    const response = await fetcher(url);
    if (!path.endsWith('/movie/1')) return response;
    return Response.json({ ...(await response.json() as object), overview: 'A slow burn about loyalty', recommendations: { results: [foreign, TITLES[2]] } });
  } });
  try {
    const { profileId: id } = await seedAccount(ctx.services, ctx.config);
    const prompts: string[] = [];
    const ai = { complete: async (_: string, prompt: string) => {
      if (prompt.startsWith('Turn')) return '{}';
      prompts.push(prompt);
      return JSON.stringify({ picks: [{ n: 0, why: 'Το δίλημμα πίστης θυμίζει το Heist.' }] });
    } } as unknown as AiService;
    const service = new ExploreService(ctx.services.db, ctx.services.metadata, ai);
    for (const film of [1, 2, 4]) await play(ctx.services.db, id, film);
    const page = () => service.home(id, 'movie');
    const first = await page();
    assert.equal(first.hero?.title, 'Haunted');
    assert.match(first.hero?.why?.note ?? '', /Heist/);
    assert.ok(!first.rows.flatMap(r => r.items).some(c => c.title === 'Other'));
    await page(); assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /slow burn about loyalty/);
    assert.match(prompts[0]!, /Lead Actor/);
    assert.match(prompts[0]!, /US/);
    assert.doesNotMatch(prompts[0]!, /"Other"/);
    const ask = await service.ask(id, 'Διάλεξε για μένα', AbortSignal.timeout(5000), { personal: true, type: 'movie' });
    assert.deepEqual(ask.results.map(c => c.title), ['Haunted']);
    const explicit = await service.search(id, readFilters({ type: 'movie', text: 'Other' }), 1);
    assert.equal(explicit.results[0]?.title, 'Other');
    released = true;
    const clock = Date.now;
    try {
      Date.now = () => clock() + 11 * 60_000;
      const refreshed = await page();
      assert.ok([refreshed.hero, ...refreshed.rows.flatMap(r => r.items)].some(c => c?.title === 'New arrival'));
      await play(ctx.services.db, id, 3);
      assert.equal((await page()).hero?.title, 'New arrival');
      const again = await service.ask(id, 'Διάλεξε για μένα', AbortSignal.timeout(5000), { personal: true, type: 'movie' });
      assert.deepEqual(again.results.map(c => c.title), ['New arrival']);
      const fallback = await new ExploreService(ctx.services.db, ctx.services.metadata, null).home(id, 'movie');
      assert.deepEqual([fallback.hero, ...fallback.rows.flatMap(r => r.items)].map(c => c?.title), ['New arrival']);
    } finally { Date.now = clock; }
  } finally { await ctx.close(); }
});

test('The existing signed-in event feed notifies other players about feedback and ratings', { timeout: 18000 }, async () => {
  const ctx = await createTestContext();
  try {
    const { profileId, headers } = await seedAccount(ctx.services, ctx.config);
    const stream = await ctx.app.request('/api/events', { headers });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    const expectEvent = async (name: string) => {
      let text = '';
      while (!text.includes(`event: ${name}`)) {
        const chunk = await reader.read();
        assert.ok(!chunk.done);
        text += decoder.decode(chunk.value, { stream: true });
      }
    };
    try {
      await expectEvent('ready');
      const service = new ExploreService(ctx.services.db, ctx.services.metadata, null);
      await service.setFeedback(profileId, 'movie', '1', 'like');
      await expectEvent('change');
      await ctx.services.db.execute(`INSERT INTO ratings (profile_id, media_type, tmdb_id, rating, rated_at)
        VALUES (?, 'movie', '2', 9, ?)`, [profileId, new Date().toISOString()]);
      await expectEvent('change');
    } finally { await reader.cancel(); }
  } finally { await ctx.close(); }
});
