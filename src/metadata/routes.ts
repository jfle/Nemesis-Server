import { genres, themes, services } from './catalogs.js';
import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { personalizeDiscover } from './personalization.js';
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

  app.get('/api/metadata/discover', requireAuth(), async (c) => {
    const q = (name:string) => optionalQuery(c,name) ?? '';
    const type = q('type') || 'movie';
    const catalog = q('catalog') || 'popular';
    const region = q('region') || 'GR';
    const genre = q('genre'), years = catalog==='recent'?'':q('years');
    const fallback = catalog==='recent'?'newest':catalog==='top_rated'?'rating':'popular';
    const order = q('sort') || fallback;
    // Best match is ranked by the browser player; the catalog's own order picks the page contents.
    const resolved = order==='match'?fallback:order;
    const sort = resolved==='rated'?'rating':resolved==='recent'?'newest':resolved;
    const detail = q('detail');
    if (detail && detail !== '1') throw badRequest('Invalid detail');
    const keyword = catalog==='custom'?q('keyword').trim().toLowerCase():'';
    if (type !== 'movie' && type !== 'series') throw badRequest('Invalid type');
    if (!/^[A-Z]{2}$/.test(region)) throw badRequest('Invalid region');
    const metadata=servicesOf(c).metadata;
    if(catalog==='services') return c.json({services:await metadata.providers(type,region)});
    if (!['popular','trending','recent','top_rated','greek','custom'].includes(catalog) &&
        !(type==='series' && (['limited','documentaries'].includes(catalog)||Object.hasOwn(themes,catalog))) &&
        !(catalog.startsWith('service-') && Object.hasOwn(services,catalog.slice(8)))) throw badRequest('Invalid catalog');
    if(catalog==='custom' && (!keyword || keyword.length>60)) throw badRequest('Enter a keyword');
    if (!['popular','rating','newest','oldest'].includes(sort)) throw badRequest('Invalid sort');
    if (genre && !genres[type].some(([id])=>id===genre)) throw badRequest('Invalid genre');
    if (years && !/^(?:old|1980|1990|2000|2010|2020|y(?:19|20)\d{2})$/.test(years)) throw badRequest('Invalid year');
    const rating=queryInt(q('minRating'),0), cap=queryInt(q('cap'),10);
    if(![0,6,7,8].includes(rating)||![6,8,10,12,15].includes(cap)) throw badRequest('Invalid rating or episode limit');
    const page = queryInt(q('page'), 1, { min: 1 });
    if (page > 500) throw badRequest('Invalid page');
    const runtime = servicesOf(c);
    const result = await runtime.metadata.discover(type,sort,genre,page,{catalog,years,rating,cap,region,keyword});
    const personalized = await personalizeDiscover(
      { db: runtime.db, metadata: runtime.metadata },
      authOf(c).profileId, type, result.results ?? [], { detail: detail === '1' },
    );
    return c.json({ ...result, results: personalized.results, history: personalized.history });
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
