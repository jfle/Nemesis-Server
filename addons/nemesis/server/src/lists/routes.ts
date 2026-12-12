import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import type { MediaType } from '../types.js';
import { MEDIA_TYPES } from '../types.js';
import { badRequest, notFound } from '../util/errors.js';
import { optionalNumber, optionalString, requiredEnum, requiredNumber, requiredString } from '../util/validate.js';

export function registerListRoutes(app: App): void {
  app.get('/api/lists', requireAuth(), async (c) => {
    const lists = await servicesOf(c).lists.listLists(authOf(c).profileId);
    return c.json({ lists });
  });

  app.post('/api/lists', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const list = await services.lists.createList(authOf(c).profileId, {
      name: requiredString(body, 'name', { maxLength: 120 }),
      description: optionalString(body, 'description', { maxLength: 1000 }) ?? null,
      kind: body.kind === 'watchlist' ? 'watchlist' : 'custom',
    });
    return c.json({ list }, 201);
  });

  app.get('/api/lists/:listId', requireAuth(), async (c) => {
    const list = await servicesOf(c).lists.getList(authOf(c).profileId, c.req.param('listId'), true);
    return c.json({ list });
  });

  app.patch('/api/lists/:listId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const list = await services.lists.updateList(authOf(c).profileId, c.req.param('listId'), {
      name: optionalString(body, 'name', { maxLength: 120 }),
      description: body.description === null ? null : optionalString(body, 'description', { maxLength: 1000 }),
    });
    return c.json({ list });
  });

  app.delete('/api/lists/:listId', requireAuth(), async (c) => {
    await servicesOf(c).lists.deleteList(authOf(c).profileId, c.req.param('listId'));
    return c.body(null, 204);
  });

  app.post('/api/lists/:listId/items', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const item = await services.lists.addItem(authOf(c).profileId, c.req.param('listId'), {
      mediaType: requiredEnum(body, 'mediaType', MEDIA_TYPES) as MediaType,
      tmdbId: requiredString(body, 'tmdbId', { maxLength: 64 }),
      season: optionalNumber(body, 'season', { integer: true, min: 0 }) ?? null,
      episode: optionalNumber(body, 'episode', { integer: true, min: 0 }) ?? null,
      title: optionalString(body, 'title', { maxLength: 300 }) ?? null,
      poster: optionalString(body, 'poster', { maxLength: 2048 }) ?? null,
      note: optionalString(body, 'note', { maxLength: 2000 }) ?? null,
    });
    return c.json({ item }, 201);
  });

  app.delete('/api/lists/:listId/items/:mediaType/:tmdbId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const removed = await services.lists.removeItem(authOf(c).profileId, c.req.param('listId'), {
      mediaType: parseMediaType(c.req.param('mediaType')),
      tmdbId: c.req.param('tmdbId'),
      season: parseOptionalInteger(c.req.query('season')),
      episode: parseOptionalInteger(c.req.query('episode')),
    });
    if (!removed) throw notFound('List item not found');
    return c.body(null, 204);
  });

  app.patch('/api/lists/:listId/items/:mediaType/:tmdbId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const target = {
      mediaType: parseMediaType(c.req.param('mediaType')),
      tmdbId: c.req.param('tmdbId'),
      season: parseOptionalInteger(c.req.query('season')),
      episode: parseOptionalInteger(c.req.query('episode')),
    };

    if (body.note !== undefined) {
      await services.lists.updateItemNote(
        authOf(c).profileId,
        c.req.param('listId'),
        target,
        body.note === null ? null : String(body.note).slice(0, 2000),
      );
    }

    if (body.position !== undefined) {
      const items = await services.lists.moveItem(
        authOf(c).profileId,
        c.req.param('listId'),
        target,
        requiredNumber(body, 'position', { integer: true, min: 0 }),
      );
      return c.json({ items });
    }

    const list = await services.lists.getList(authOf(c).profileId, c.req.param('listId'), true);
    return c.json({ list });
  });
}

function parseMediaType(value: string): MediaType {
  if (!(MEDIA_TYPES as readonly string[]).includes(value)) {
    throw badRequest('mediaType must be movie or series');
  }
  return value as MediaType;
}

function parseOptionalInteger(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw badRequest('season/episode must be a non-negative integer');
  return parsed;
}
