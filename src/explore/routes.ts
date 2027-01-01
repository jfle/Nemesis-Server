import type { AiService } from '../ai/service.js';
import type { App, AppContext } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { optionalQuery, readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import { MEDIA_TYPES, type MediaType } from '../types.js';
import { badRequest } from '../util/errors.js';
import { optionalNumber, requiredEnum, requiredString } from '../util/validate.js';
import { ExploreService, readFilters } from './service.js';

/** Explore ("search 2.0"). It runs next to Discover and Search, which stay as they are. */
export function registerExploreRoutes(app: App, ai: AiService): void {
  let service: ExploreService | null = null;
  const explore = (c: AppContext) => (service ??= new ExploreService(servicesOf(c).db, servicesOf(c).metadata, ai));
  const body = (c: AppContext) => readJsonBody(c, Math.min(servicesOf(c).config.maxBodyBytes, 256 * 1024));

  app.get('/api/explore/options', requireAuth(), async (c) => c.json(await explore(c).options(authOf(c).profileId)));

  app.get('/api/explore/home', requireAuth(), async (c) => {
    const type = optionalQuery(c, 'type') ?? 'all';
    if (!['all', 'movie', 'series'].includes(type)) throw badRequest('type must be all, movie or series');
    return c.json(await explore(c).home(authOf(c).profileId, type as 'all' | MediaType));
  });

  app.get('/api/explore/suggest', requireAuth(), async (c) => c.json(await explore(c).suggest((optionalQuery(c, 'q') ?? '').slice(0, 100))));

  app.post('/api/explore/search', requireAuth(), async (c) => {
    const input = await body(c);
    const page = optionalNumber(input, 'page', { integer: true, min: 1, max: 160 }) ?? 1;
    return c.json(await explore(c).search(authOf(c).profileId, readFilters(input.filters), page));
  });

  app.post('/api/explore/ask', requireAuth(), async (c) => {
    const input = await body(c);
    const text = requiredString(input, 'text', { maxLength: 300 });
    return c.json(await explore(c).ask(authOf(c).profileId, text, c.req.raw.signal, { type: readFilters(input).type, personal: input.personal === true }));
  });

  app.put('/api/explore/feedback', requireAuth(), async (c) => {
    const input = await body(c);
    const type = requiredEnum(input, 'mediaType', MEDIA_TYPES) as MediaType;
    const tmdbId = requiredString(input, 'tmdbId', { maxLength: 12, pattern: /^\d+$/ });
    const value = input.value === null ? null : requiredEnum(input, 'value', ['like', 'dislike', 'seen'] as const);
    await explore(c).setFeedback(authOf(c).profileId, type, tmdbId, value);
    return c.json({ value });
  });

  app.put('/api/explore/shelves', requireAuth(), async (c) =>
    c.json({ shelves: await explore(c).saveShelves(authOf(c).profileId, (await body(c)).shelves) }));
}
