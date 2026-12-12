import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { optionalQuery, readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import type { MediaType, ViewingEventSource, ViewingEventType } from '../types.js';
import { MEDIA_TYPES, VIEWING_EVENT_SOURCES, VIEWING_EVENT_TYPES } from '../types.js';
import { badRequest } from '../util/errors.js';
import { isIsoTimestamp } from '../util/time.js';
import {
  optionalBoolean,
  optionalEnum,
  optionalNumber,
  optionalString,
  queryInt,
  requiredEnum,
  requiredString,
} from '../util/validate.js';

export function registerHistoryRoutes(app: App): void {
  app.post('/api/viewing/sessions', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const result = await services.history.startSession(authOf(c).profileId, {
      mediaType: requiredEnum(body, 'mediaType', MEDIA_TYPES) as MediaType,
      tmdbId: requiredString(body, 'tmdbId', { maxLength: 64 }),
      season: optionalNumber(body, 'season', { integer: true, min: 0 }) ?? null,
      episode: optionalNumber(body, 'episode', { integer: true, min: 0 }) ?? null,
      positionSeconds: optionalNumber(body, 'positionSeconds', { min: 0 }) ?? 0,
      deviceId: optionalString(body, 'deviceId', { maxLength: 120 }),
      occurredAt: optionalString(body, 'occurredAt', { maxLength: 40 }),
    });
    return c.json(result, 201);
  });

  app.post('/api/viewing/sessions/:sessionId/end', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const result = await services.history.endSession(authOf(c).profileId, c.req.param('sessionId'), {
      positionSeconds: optionalNumber(body, 'positionSeconds', { min: 0 }),
      durationSeconds: optionalNumber(body, 'durationSeconds', { min: 0 }),
      finished: optionalBoolean(body, 'finished'),
    });
    return c.json(result);
  });

  app.post('/api/viewing/events', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const event = await services.history.appendEvent(authOf(c).profileId, {
      mediaType: requiredEnum(body, 'mediaType', MEDIA_TYPES) as MediaType,
      tmdbId: requiredString(body, 'tmdbId', { maxLength: 64 }),
      season: optionalNumber(body, 'season', { integer: true, min: 0 }) ?? null,
      episode: optionalNumber(body, 'episode', { integer: true, min: 0 }) ?? null,
      eventType: requiredEnum(body, 'eventType', VIEWING_EVENT_TYPES) as ViewingEventType,
      positionSeconds: optionalNumber(body, 'positionSeconds', { min: 0 }),
      durationSeconds: optionalNumber(body, 'durationSeconds', { min: 0 }),
      occurredAt: optionalString(body, 'occurredAt', { maxLength: 40 }),
      source: (optionalEnum(body, 'source', VIEWING_EVENT_SOURCES) ?? 'player') as ViewingEventSource,
      deviceId: optionalString(body, 'deviceId', { maxLength: 120 }),
      sessionId: optionalString(body, 'sessionId', { maxLength: 64 }),
      payload: body.payload,
    });
    return c.json({ event }, 201);
  });

  app.get('/api/history', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const mediaType = optionalQuery(c, 'mediaType');
    if (mediaType !== undefined && !(MEDIA_TYPES as readonly string[]).includes(mediaType)) {
      throw badRequest('mediaType must be movie or series');
    }
    const since = optionalQuery(c, 'since');
    const until = optionalQuery(c, 'until');
    if (since !== undefined && !isIsoTimestamp(since)) throw badRequest('since must be an ISO timestamp');
    if (until !== undefined && !isIsoTimestamp(until)) throw badRequest('until must be an ISO timestamp');
    const watched = optionalQuery(c, 'watched');
    const page = await services.history.history(authOf(c).profileId, {
      mediaType: mediaType as MediaType | undefined,
      watched: watched === undefined ? undefined : watched === 'true' || watched === '1',
      since,
      until,
      limit: queryInt(optionalQuery(c, 'limit'), 50, { min: 1, max: 200 }),
      offset: queryInt(optionalQuery(c, 'offset'), 0, { min: 0 }),
    });
    return c.json(page);
  });

  app.get('/api/history/continue-watching', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const items = await services.history.continueWatching(
      authOf(c).profileId,
      queryInt(optionalQuery(c, 'limit'), 20, { min: 1, max: 100 }),
      queryInt(optionalQuery(c, 'days'), services.config.continueWatchingDays, { min: 1, max: 3650 }),
    );
    return c.json({ items });
  });

  app.get('/api/history/stats', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const days = queryInt(optionalQuery(c, 'days'), 30, { min: 1, max: 3650 });
    return c.json(await services.history.stats(authOf(c).profileId, days));
  });

  app.get('/api/history/:mediaType/:tmdbId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const mediaType = c.req.param('mediaType');
    if (!(MEDIA_TYPES as readonly string[]).includes(mediaType)) {
      throw badRequest('mediaType must be movie or series');
    }
    const result = await services.history.mediaHistory(
      authOf(c).profileId,
      mediaType as MediaType,
      c.req.param('tmdbId'),
    );
    return c.json(result);
  });
}
