import { completion } from './completion.js';
import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { booleanQuery, optionalQuery, readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import type { AddItemInput, ItemStatePatch, LibraryKind } from '../library/service.js';
import { LIBRARY_KINDS, LIBRARY_ITEM_SORTS } from '../library/service.js';
import type { MediaTarget, MediaType } from '../types.js';
import { MEDIA_TYPES, mediaTarget } from '../types.js';
import {
  optionalBoolean,
  optionalEnum,
  optionalNumber,
  optionalString,
  queryInt,
  requiredEnum,
  requiredString,
} from '../util/validate.js';

export function registerLibraryRoutes(app: App): void {
  // -------------------------------------------------------------- libraries

  app.get('/api/libraries', requireAuth(), async (c) => {
    const libraries = await servicesOf(c).library.listLibraries(authOf(c).profileId);
    return c.json({ libraries });
  });

  app.post('/api/libraries', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const name = requiredString(body, 'name', { maxLength: 120 });
    const kind = (body.kind === undefined ? 'mixed' : requiredEnum(body, 'kind', LIBRARY_KINDS)) as LibraryKind;
    const library = await services.library.createLibrary(authOf(c).profileId, { name, kind });
    return c.json({ library }, 201);
  });

  app.get('/api/libraries/:libraryId', requireAuth(), async (c) => {
    const library = await servicesOf(c).library.getLibrary(authOf(c).profileId, c.req.param('libraryId'));
    return c.json({ library });
  });

  app.patch('/api/libraries/:libraryId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const name = optionalString(body, 'name', { maxLength: 120 });
    const kind = body.kind === undefined ? undefined : (requiredEnum(body, 'kind', LIBRARY_KINDS) as LibraryKind);
    const library = await services.library.updateLibrary(authOf(c).profileId, c.req.param('libraryId'), { name, kind });
    return c.json({ library });
  });

  app.delete('/api/libraries/:libraryId', requireAuth(), async (c) => {
    await servicesOf(c).library.deleteLibrary(authOf(c).profileId, c.req.param('libraryId'));
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------ items

  app.get('/api/libraries/:libraryId/items', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const yearMinRaw = optionalQuery(c, 'yearMin');
    const yearMaxRaw = optionalQuery(c, 'yearMax');
    const category = optionalQuery(c,'category');
    const included = category && ['remaining','watched','both'].includes(category)
      ? await completion(services,authOf(c).profileId,c.req.param('libraryId')) : undefined;
    const page = await services.library.listItems(authOf(c).profileId, c.req.param('libraryId'), {
      limit: queryInt(optionalQuery(c, 'limit'), 50, { min: 1, max: 200 }),
      offset: queryInt(optionalQuery(c, 'offset'), 0, { min: 0 }),
      includeRemoved: booleanQuery(c, 'includeRemoved'),
      includeHidden: booleanQuery(c, 'includeHidden'),
      search: optionalQuery(c, 'search') || undefined,
      mediaType: optionalEnum({ mediaType: optionalQuery(c, 'mediaType') }, 'mediaType', MEDIA_TYPES),
      watched: booleanQuery(c, 'watched'),
      ...(included && category !== 'both' ? {completedSeries:[...included],completed:category==='watched'} : {}),
      genre: optionalQuery(c, 'genre') || undefined,
      yearMin: yearMinRaw === undefined ? undefined : queryInt(yearMinRaw, 0, { min: 1800, max: 3000 }),
      yearMax: yearMaxRaw === undefined ? undefined : queryInt(yearMaxRaw, 0, { min: 1800, max: 3000 }),
      sort: optionalEnum({ sort: optionalQuery(c, 'sort') }, 'sort', LIBRARY_ITEM_SORTS),
    });
    if (included) for (const item of page.items) {
      item.state.completed = item.mediaType === 'series' ? included.has(item.tmdbId) : item.state.watched;
    }
    return c.json(page);
  });

  app.post('/api/libraries/:libraryId/items', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const item = await services.library.addItem(
      authOf(c).profileId,
      c.req.param('libraryId'),
      parseAddItem(body),
    );
    return c.json({ item }, 201);
  });

  app.get('/api/library/items/:itemId', requireAuth(), async (c) => {
    const item = await servicesOf(c).library.getItem(authOf(c).profileId, c.req.param('itemId'));
    return c.json({ item });
  });

  app.patch('/api/library/items/:itemId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const item = await services.library.updateItem(authOf(c).profileId, c.req.param('itemId'), {
      title: optionalString(body, 'title', { maxLength: 300 }),
      year: optionalNumber(body, 'year', { integer: true, min: 1800, max: 3000 }),
      poster: optionalString(body, 'poster', { maxLength: 2048 }),
      background: optionalString(body, 'background', { maxLength: 2048 }),
      overview: optionalString(body, 'overview', { maxLength: 4000 }),
      genres: Array.isArray(body.genres) ? body.genres.filter((value): value is string => typeof value === 'string') : undefined,
      externalIds:
        typeof body.externalIds === 'object' && body.externalIds !== null && !Array.isArray(body.externalIds)
          ? (body.externalIds as Record<string, string>)
          : undefined,
    });
    return c.json({ item });
  });

  app.delete('/api/library/items/:itemId', requireAuth(), async (c) => {
    await servicesOf(c).library.removeItem(authOf(c).profileId, c.req.param('itemId'));
    return c.body(null, 204);
  });

  app.patch('/api/library/items/:itemId/state', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);

    const patch: ItemStatePatch = {
      hidden: optionalBoolean(body, 'hidden'),
      noNotif: optionalBoolean(body, 'noNotif'),
      note: body.note === null ? null : optionalString(body, 'note', { maxLength: 2000 }),
      sortPosition: body.sortPosition === null ? null : optionalNumber(body, 'sortPosition'),
    };

    const item = await services.library.updateItemState(authOf(c).profileId, c.req.param('itemId'), patch);
    return c.json({ item });
  });

  app.post('/api/library/items/:itemId/watched', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const profileId = authOf(c).profileId;
    const itemId = c.req.param('itemId');
    const body = await readJsonBody(c, services.config.maxBodyBytes);

    const watched = optionalBoolean(body, 'watched') ?? true;
    const season = optionalNumber(body, 'season', { integer: true, min: 0 });
    const episode = optionalNumber(body, 'episode', { integer: true, min: 0 });

    if (season !== undefined) {
      const item = await services.library.setSeriesProgressWatched(profileId, itemId, {
        season,
        episode: episode ?? null,
        watched,
      });
      return c.json({ item });
    }

    const item = await services.library.setItemWatched(profileId, itemId, watched);
    return c.json({ item });
  });

  app.delete('/api/library/items/:itemId/watched', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const item = await services.library.setItemWatched(authOf(c).profileId, c.req.param('itemId'), false);
    return c.json({ item });
  });

  app.post('/api/library/items/:itemId/dismiss', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const dismissed = optionalBoolean(body, 'dismissed') ?? true;
    const item = await services.library.dismissItem(authOf(c).profileId, c.req.param('itemId'), dismissed);
    return c.json({ item });
  });

  // Dismissal for a title that is not necessarily in a library, e.g. an item
  // shown in continue-watching.
  app.post('/api/library/dismissals', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const target = parseTarget(body);
    const dismissed = optionalBoolean(body, 'dismissed') ?? true;
    await services.library.dismissMedia(authOf(c).profileId, target, dismissed);
    return c.json({ dismissed, mediaType: target.mediaType, tmdbId: target.tmdbId });
  });
}

function parseAddItem(body: Record<string, unknown>): AddItemInput {
  const mediaType = requiredEnum(body, 'mediaType', MEDIA_TYPES) as MediaType;
  const genres = Array.isArray(body.genres)
    ? body.genres.filter((value): value is string => typeof value === 'string')
    : undefined;

  const externalIds =
    typeof body.externalIds === 'object' && body.externalIds !== null && !Array.isArray(body.externalIds)
      ? Object.fromEntries(
          Object.entries(body.externalIds as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : undefined;

  return {
    mediaType,
    tmdbId: requiredString(body, 'tmdbId', { maxLength: 64 }),
    title: requiredString(body, 'title', { maxLength: 300 }),
    originalTitle: optionalString(body, 'originalTitle', { maxLength: 300 }),
    year: optionalNumber(body, 'year', { integer: true, min: 1800, max: 3000 }),
    poster: optionalString(body, 'poster', { maxLength: 2048 }),
    background: optionalString(body, 'background', { maxLength: 2048 }),
    overview: optionalString(body, 'overview', { maxLength: 4000 }),
    runtimeMinutes: optionalNumber(body, 'runtimeMinutes', { min: 0, max: 1000 }),
    genres,
    externalIds,
  };
}

function parseTarget(body: Record<string, unknown>): MediaTarget {
  const mediaType = requiredEnum(body, 'mediaType', MEDIA_TYPES) as MediaType;
  const tmdbId = requiredString(body, 'tmdbId', { maxLength: 64 });
  const season = optionalNumber(body, 'season', { integer: true, min: 0 });
  const episode = optionalNumber(body, 'episode', { integer: true, min: 0 });
  return mediaTarget({ mediaType, tmdbId, season: season ?? null, episode: episode ?? null });
}
