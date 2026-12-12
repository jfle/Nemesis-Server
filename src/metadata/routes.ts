import type { App } from '../http/context.js';
import { servicesOf } from '../http/context.js';
import { optionalQuery } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import type { MediaType } from '../types.js';
import { MEDIA_TYPES } from '../types.js';
import { badRequest, notFound } from '../util/errors.js';
import { queryInt, requiredString } from '../util/validate.js';

export function registerMetadataRoutes(app: App): void {
  app.get('/api/metadata/status', requireAuth(), async (c) => {
    const services = servicesOf(c);
    return c.json({
      enabled: services.metadata.enabled,
      cacheTtlSeconds: services.config.metadataCacheTtlSeconds,
    });
  });

  app.get('/api/metadata/search', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const query = requiredString({ query: c.req.query('query') }, 'query', { maxLength: 200 });
    const typeRaw = optionalQuery(c, 'type') ?? 'multi';
    if (!['movie', 'series', 'multi'].includes(typeRaw)) {
      throw badRequest('type must be movie, series or multi');
    }
    const result = await services.metadata.search(
      query,
      typeRaw as 'movie' | 'series' | 'multi',
      queryInt(optionalQuery(c, 'limit'), 20, { min: 1, max: 50 }),
    );
    return c.json(result);
  });

  app.get('/api/metadata/series/:tmdbId/seasons/:season', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const season = Number(c.req.param('season'));
    if (!Number.isInteger(season) || season < 0) throw badRequest('season must be a non-negative integer');
    const result = await services.metadata.season(c.req.param('tmdbId'), season);
    if (!result) throw notFound('Season not found');
    return c.json({ season: result });
  });

  app.get('/api/metadata/:mediaType/:tmdbId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const mediaType = c.req.param('mediaType');
    if (!(MEDIA_TYPES as readonly string[]).includes(mediaType)) {
      throw badRequest('mediaType must be movie or series');
    }
    const details = await services.metadata.details(mediaType as MediaType, c.req.param('tmdbId'));
    if (!details) throw notFound('Title not found');
    return c.json({ details });
  });
}
