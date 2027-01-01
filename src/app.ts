import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { registerAiRoutes } from './ai/routes.js';
import { AiService } from './ai/service.js';
import { registerExploreRoutes } from './explore/routes.js';
import { setTranslator } from './ai/shared.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerDevRoutes } from './auth/routes.dev.js';
import { registerProfileRoutes } from './auth/routes.profiles.js';
import { describeConfig, remoteAccessInfo } from './config.js';
import type { ServerConfig } from './config.js';
import type { Database } from './db/types.js';
import { registerHistoryRoutes } from './history/routes.js';
import { registerImportRoutes } from './import/routes.js';
import type { App, AppContext, AppEnv, TrustedIngressUser } from './http/context.js';
import { contextMiddleware, requireAuth } from './http/middleware.js';
import { servicesOf } from './http/context.js';
import { FixedWindowRateLimiter, authFailureLimit, rateLimit } from './http/ratelimit.js';
import { registerLibraryRoutes } from './library/routes.js';
import { registerListRoutes } from './lists/routes.js';
import { registerMetadataRoutes } from './metadata/routes.js';
import { registerSettingsRoutes } from './settings/routes.js';
import { registerSyncRoutes } from './sync/routes.js';
import { registerExportRoutes } from './export/routes.js';
import { registerReleasesRoutes } from './releases/routes.js';
import { registerRealtimeRoutes } from './http/realtime.js';
import { registerRatingRoutes } from './ratings/routes.js';
import { createServices } from './services.js';
import type { CreateServicesOptions } from './services.js';
import { HttpError } from './util/errors.js';
import type { FetchLike } from './util/fetch.js';
import { nowIso } from './util/time.js';
import { SERVICE_NAME, VERSION } from './version.js';
import { renderConsole } from './web/console.js';
import { PLAYER_ROUTES, renderApp } from './web/app.js';
import { renderDevicePage } from './web/device.js';
import { logError } from './logs/index.js';

export interface BuildAppOptions extends CreateServicesOptions {
  db: Database;
  config: ServerConfig;
  /** Injectable for tests. Defaults to the platform fetch. */
  fetch?: FetchLike;
  /**
   * Resolves the Home Assistant user attached to an ingress session, or
   * null. Only the Node entry supplies one (Supervisor proxy address +
   * X-Remote-User-* headers); Workers/direct deployments leave it unset
   * and ingress sign-in stays unavailable there.
   */
  ingressUserResolver?: (c: AppContext) => TrustedIngressUser | null | Promise<TrustedIngressUser | null>;
}

export function buildApp(options: BuildAppOptions): App {
  const services = createServices(options.db, options.config, { now: options.now, fetch: options.fetch });
  const app = new Hono<AppEnv>();

  app.use('*', contextMiddleware(services));
  // The internet-facing listener is hardened in code, whatever the options
  // say: rate limits first (before any handler runs), no ingress identity.
  const isPublic = options.config.publicListener === true;
  if (isPublic) {
    const trustProxy = false;
    const publicLimiter = new FixedWindowRateLimiter(options.config.rateLimitPublicPerMinute ?? 600);
    const failureLimiter = new FixedWindowRateLimiter(options.config.rateLimitPublicAuthFailuresPerMinute ?? 20);
    app.use('*', rateLimit({ limiter: publicLimiter, bucket: 'public', trustProxy }));
    app.use('*', authFailureLimit({ limiter: failureLimiter, bucket: 'public-auth-failures', trustProxy }));
    app.use('*', async (c, next) => {
      await next();
      c.header('Strict-Transport-Security', 'max-age=31536000');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Referrer-Policy', 'no-referrer');
    });
  }
  if (options.ingressUserResolver && !isPublic) {
    const resolveIngressUser = options.ingressUserResolver;
    app.use('*', async (c, next) => {
      const ingressUser = await resolveIngressUser(c);
      if (ingressUser) c.set('ingressUser', ingressUser);
      await next();
    });
  }
  app.use(
    '*',
    cors({
      origin: '*',
      allowHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'X-Nemesis-Ingress'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      exposeHeaders: ['x-request-id'],
      maxAge: 86400,
    }),
  );

  app.onError((error, c) => {
    const requestId = c.get('requestId');
    if (error instanceof HttpError) {
      if (error.status >= 500) {
        console.error(`[${requestId}] ${error.code}: ${error.message}`);
        logError('server', `HTTP ${error.status}: ${error.message}`, undefined, {
          requestId, method: c.req.method, path: c.req.path, code: error.code,
        });
      }
      return c.json(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(error.details === undefined ? {} : { details: error.details }),
          },
          requestId,
        },
        error.status as ContentfulStatusCode,
      );
    }
    console.error(`[${requestId}] unhandled error`, error);
    logError('server', 'Unhandled server error', error, { requestId, method: c.req.method, path: c.req.path });
    return c.json(
      { error: { code: 'internal_error', message: 'Unexpected server error' }, requestId },
      500,
    );
  });

  app.notFound((c) =>
    c.json({ error: { code: 'not_found', message: 'Route not found' }, requestId: c.get('requestId') }, 404),
  );

  // The browser player opens at / (the Home Assistant panel) and at /home, /discover,
  // /search and /library (dashboard buttons). The admin console moved to /console.
  const consolePage = (c: Context) => options.config.consoleEnabled ? c.html(renderConsole({ devLogin: options.config.allowInsecureConfig })) : c.notFound();
  app.get('/console', consolePage);
  app.get('/web-player', (c) => options.config.consoleEnabled ? c.html(renderApp()) : c.notFound());
  for (const route of PLAYER_ROUTES) {
    app.get('/' + route, (c) => options.config.consoleEnabled ? c.html(renderApp()) : c.notFound());
  }
  app.get('/', (c) =>
    options.config.consoleEnabled
      ? c.html(renderApp())
      : c.json({
          name: SERVICE_NAME,
          version: VERSION,
          api: '/api',
          health: '/health',
        }),
  );

  // Device-pairing approval page (the verificationUri handed to TVs).
  // Served even when the console is disabled: pairing must work on
  // API-only deployments too. Approval itself still requires a session.
  app.get('/device', (c) =>
    c.html(renderDevicePage({ devLogin: options.config.allowInsecureConfig })),
  );

  app.get('/health', async (c) => {
    const startedAt = Date.now();
    let database = 'ok';
    try {
      const row = await services.db.queryOne<{ ok: number }>('SELECT 1 AS ok');
      if (row?.ok !== 1) database = 'unexpected';
    } catch {
      database = 'unavailable';
    }
    return c.json(
      {
        status: database === 'ok' ? 'ok' : 'degraded',
        version: VERSION,
        time: nowIso(),
        checks: {
          database,
          metadata: services.metadata.enabled ? 'configured' : 'disabled',
        },
        uptimeCheckMs: Date.now() - startedAt,
      },
      database === 'ok' ? 200 : 503,
    );
  });

  app.get('/api', async (c) =>
    c.json({
      name: SERVICE_NAME,
      version: VERSION,
      instanceId: await services.serverInfo.getInstanceId(),
      config: describeConfig(options.config, { redactPublicUrl: true }),
      endpoints: ENDPOINTS,
    }),
  );

  if (isPublic) {
    // Sign-in that only makes sense on the LAN or through Home Assistant.
    const unavailable = (c: AppContext) =>
      c.json({ error: { code: 'not_found', message: 'Route not found' }, requestId: c.get('requestId') }, 404);
    app.all('/api/dev/*', unavailable);
    app.all('/api/auth/ingress', unavailable);
  }

  // Where paired players can reach this server from outside the home network.
  app.get('/api/server/remote', requireAuth(), (c) =>
    c.json({ remote: remoteAccessInfo(servicesOf(c).config), fingerprint: servicesOf(c).config.remoteTls?.certSha256 ?? null }),
  );

  // Rate limiting covers the unauthenticated and expensive endpoints. It is
  // skipped in tests, which build far more requests per second than a client.
  if (options.config.rateLimitEnabled) {
    const authLimiter = new FixedWindowRateLimiter(options.config.rateLimitAuthPerMinute);
    const deviceLimiter = new FixedWindowRateLimiter(options.config.rateLimitDevicePerMinute);
    const importLimiter = new FixedWindowRateLimiter(options.config.rateLimitImportPerMinute);
    const shared = { trustProxy: options.config.trustProxy };

    app.use('/api/auth/refresh', rateLimit({ limiter: authLimiter, bucket: 'refresh', ...shared }));
    app.use('/api/auth/device/start', rateLimit({ limiter: authLimiter, bucket: 'device-start', ...shared }));
    app.use('/api/auth/device/token', rateLimit({ limiter: deviceLimiter, bucket: 'device-token', ...shared }));
    app.use('/api/import/stremio', rateLimit({ limiter: importLimiter, bucket: 'import', ...shared }));
    app.use('/api/calendar', rateLimit({ limiter: authLimiter, bucket: 'calendar', ...shared }));
    app.use('/api/auth/ingress', rateLimit({ limiter: authLimiter, bucket: 'ingress', ...shared }));
  }

  registerAuthRoutes(app);
  registerDevRoutes(app);
  registerProfileRoutes(app);
  registerLibraryRoutes(app);
  registerHistoryRoutes(app);
  registerSyncRoutes(app);
  registerRatingRoutes(app);
  registerListRoutes(app);
  registerImportRoutes(app);
  registerMetadataRoutes(app);
  registerSettingsRoutes(app);
  const ai = new AiService(options.db, {
    deepseekApiKey: options.config.deepseekApiKey,
    deepseekModel: options.config.deepseekModel,
    translationProviders: options.config.translationProviders,
    dataEncryptionKey: options.config.dataEncryptionKey,
  });
  // Seal keys saved before encryption was switched on; reads also seal lazily.
  ai.sealStoredKeys().catch(error => console.warn('Could not encrypt stored translation keys:', error));
  registerAiRoutes(app, ai);
  setTranslator(ai);
  registerExploreRoutes(app, ai);
  registerExportRoutes(app);
  registerReleasesRoutes(app);
  registerRealtimeRoutes(app);

  return app;
}

const ENDPOINTS = {
  auth: [
    'GET /device',
    'POST /api/auth/refresh',
    'POST /api/auth/logout',
    'DELETE /api/auth/account',
    'POST /api/auth/ingress',
    'GET /api/auth/me',
    'GET /api/auth/sessions',
    'DELETE /api/auth/sessions/:sessionId',
    'POST /api/auth/device/start',
    'GET /api/auth/device/pending',
    'POST /api/auth/device/approve',
    'POST /api/auth/device/token',
    'GET /api/server/remote',
  ],
  profiles: [
    'GET /api/profiles',
    'POST /api/profiles',
    'PATCH /api/profiles/:profileId',
    'DELETE /api/profiles/:profileId',
    'GET /api/profiles/:profileId/members',
    'DELETE /api/profiles/:profileId/members/:subject',
    'POST /api/profiles/:profileId/invites',
    'POST /api/profiles/join',
  ],
  libraries: [
    'GET /api/libraries',
    'POST /api/libraries',
    'GET /api/libraries/:libraryId',
    'PATCH /api/libraries/:libraryId',
    'DELETE /api/libraries/:libraryId',
    'GET /api/libraries/:libraryId/items',
    'POST /api/libraries/:libraryId/items',
  ],
  libraryItems: [
    'GET /api/library/items/:itemId',
    'PATCH /api/library/items/:itemId',
    'DELETE /api/library/items/:itemId',
    'PATCH /api/library/items/:itemId/state',
    'POST /api/library/items/:itemId/watched',
    'DELETE /api/library/items/:itemId/watched',
    'POST /api/library/items/:itemId/dismiss',
    'POST /api/library/dismissals',
  ],
  sync: ['GET /api/sync/library'],
  viewing: [
    'POST /api/viewing/sessions',
    'POST /api/viewing/sessions/:sessionId/end',
    'POST /api/viewing/events',
    'GET /api/history',
    'GET /api/history/continue-watching',
    'GET /api/history/stats',
    'GET /api/history/:mediaType/:tmdbId',
  ],
  ratings: ['PUT /api/ratings', 'GET /api/ratings', 'GET /api/ratings/:mediaType/:tmdbId', 'DELETE /api/ratings/:mediaType/:tmdbId'],
  favorites: [
    'PUT /api/favorites',
    'GET /api/favorites',
    'GET /api/favorites/:mediaType/:tmdbId',
    'DELETE /api/favorites/:mediaType/:tmdbId',
  ],
  lists: [
    'GET /api/lists',
    'POST /api/lists',
    'GET /api/lists/:listId',
    'PATCH /api/lists/:listId',
    'DELETE /api/lists/:listId',
    'POST /api/lists/:listId/items',
    'PATCH /api/lists/:listId/items/:mediaType/:tmdbId',
    'DELETE /api/lists/:listId/items/:mediaType/:tmdbId',
  ],
  imports: ['POST /api/import/stremio', 'GET /api/import/jobs'],
  explore: [
    'GET /api/explore/options',
    'GET /api/explore/home',
    'GET /api/explore/suggest',
    'POST /api/explore/search',
    'POST /api/explore/ask',
    'PUT /api/explore/feedback',
    'PUT /api/explore/shelves',
  ],
  metadata: [
    'GET /api/metadata/status',
    'GET /api/metadata/discover',
    'GET /api/metadata/search',
    'GET /api/metadata/:mediaType/:tmdbId',
    'GET /api/metadata/series/:tmdbId/seasons/:season',
  ],
  settings: ['GET /api/settings', 'PUT /api/settings', 'PATCH /api/settings'],
  translation: ['GET /api/ai', 'GET /api/ai/config', 'PUT /api/ai', 'POST /api/ai/translate'],
  releases: [
    'GET /api/calendar',
    'GET /api/calendar/subscription',
    'GET /api/notifications',
    'POST /api/notifications/read-all',
    'POST /api/notifications/:notificationId/read',
  ],
  data: ['GET /api/export', 'GET /api/events'],
  cast: [
    'GET /api/cast/devices',
    'GET /api/cast/status',
    'POST /api/cast/start',
    'POST /api/cast/subtitles',
    'POST /api/cast/skip',
    'POST /api/cast/seek',
    'POST /api/cast/play',
    'POST /api/cast/pause',
    'POST /api/cast/stop',
  ],
  logs: [
    'POST /api/logs/player',
    'GET /api/logs',
    'GET /logs?token=...',
  ],
};
