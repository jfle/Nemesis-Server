import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { optionalQuery, readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import type { MediaType } from '../types.js';
import { MEDIA_TYPES } from '../types.js';
import { badRequest } from '../util/errors.js';
import { optionalNumber, queryInt, requiredEnum, requiredNumber, requiredString } from '../util/validate.js';

export function registerRatingRoutes(app: App): void {
  app.put('/api/ratings', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const rating = await services.ratings.setRating(
      authOf(c).profileId,
      {
        mediaType: requiredEnum(body, 'mediaType', MEDIA_TYPES) as MediaType,
        tmdbId: requiredString(body, 'tmdbId', { maxLength: 64 }),
        season: optionalNumber(body, 'season', { integer: true, min: 0 }) ?? null,
        episode: optionalNumber(body, 'episode', { integer: true, min: 0 }) ?? null,
      },
      requiredNumber(body, 'rating', { min: 0.5, max: 10 }),
    );
    return c.json({ rating });
  });

  app.get('/api/ratings', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const mediaType = optionalQuery(c, 'mediaType');
    if (mediaType !== undefined && !(MEDIA_TYPES as readonly string[]).includes(mediaType)) {
      throw badRequest('mediaType must be movie or series');
    }
    const page = await services.ratings.listRatings(authOf(c).profileId, {
      mediaType: mediaType as MediaType | undefined,
      limit: queryInt(optionalQuery(c, 'limit'), 50, { min: 1, max: 200 }),
      offset: queryInt(optionalQuery(c, 'offset'), 0, { min: 0 }),
    });
    return c.json(page);
  });

  app.get('/api/ratings/:mediaType/:tmdbId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const rating = await services.ratings.getRating(authOf(c).profileId, {
      mediaType: parseMediaType(c.req.param('mediaType')),
      tmdbId: c.req.param('tmdbId'),
      season: querySeason(c.req.query('season')),
      episode: querySeason(c.req.query('episode')),
    });
    return c.json({ rating });
  });

  app.delete('/api/ratings/:mediaType/:tmdbId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const removed = await services.ratings.removeRating(authOf(c).profileId, {
      mediaType: parseMediaType(c.req.param('mediaType')),
      tmdbId: c.req.param('tmdbId'),
      season: querySeason(c.req.query('season')),
      episode: querySeason(c.req.query('episode')),
    });
    return c.json({ removed });
  });

  // -------------------------------------------------------------- favorites

  app.put('/api/favorites', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const favorite = await services.ratings.addFavorite(authOf(c).profileId, {
      mediaType: requiredEnum(body, 'mediaType', MEDIA_TYPES) as MediaType,
      tmdbId: requiredString(body, 'tmdbId', { maxLength: 64 }),
    });
    return c.json({ favorite }, 201);
  });

  app.get('/api/favorites', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const page = await services.ratings.listFavorites(authOf(c).profileId, {
      limit: queryInt(optionalQuery(c, 'limit'), 50, { min: 1, max: 200 }),
      offset: queryInt(optionalQuery(c, 'offset'), 0, { min: 0 }),
    });
    return c.json(page);
  });

  app.get('/api/favorites/:mediaType/:tmdbId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const favorite = await services.ratings.isFavorite(authOf(c).profileId, {
      mediaType: parseMediaType(c.req.param('mediaType')),
      tmdbId: c.req.param('tmdbId'),
    });
    return c.json({ favorite });
  });

  app.delete('/api/favorites/:mediaType/:tmdbId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const removed = await services.ratings.removeFavorite(authOf(c).profileId, {
      mediaType: parseMediaType(c.req.param('mediaType')),
      tmdbId: c.req.param('tmdbId'),
    });
    return c.json({ removed });
  });
}

function parseMediaType(value: string): MediaType {
  if (!(MEDIA_TYPES as readonly string[]).includes(value)) {
    throw badRequest('mediaType must be movie or series');
  }
  return value as MediaType;
}

function querySeason(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw badRequest('season/episode must be a non-negative integer');
  return parsed;
}
