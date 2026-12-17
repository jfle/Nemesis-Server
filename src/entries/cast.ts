import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { App } from '../http/context.js';
import { requireAuth } from '../http/middleware.js';
import { readJsonBody } from '../http/body.js';
import { optionalNumber, optionalString, requiredNumber, requiredString, type JsonObject } from '../util/validate.js';
import { CastError, type CastManager } from '../cast/manager.js';

const MAX_BODY = 4 * 1024 * 1024;

/** Cast routes used by the browser web player and the Home Assistant integration. */
export function registerCastRoutes(app: App, manager: CastManager): void {
  app.get('/api/cast/devices', requireAuth(), async c => {
    c.header('Cache-Control', 'private, no-store');
    const refresh = c.req.query('refresh') === '1';
    return c.json({ devices: await manager.devices(refresh) });
  });

  app.post('/api/cast/start', requireAuth(), async c => {
    const auth = c.get('auth');
    const body = await readJsonBody(c, MAX_BODY);
    try {
      const session = await manager.startFromPlayer(auth.profileId, {
        device: optionalString(body, 'device', { maxLength: 256 }),
        ticket: optionalString(body, 'ticket', { maxLength: 128 }),
        url: optionalString(body, 'url', { maxLength: 4096 }),
        title: optionalString(body, 'title', { maxLength: 512 }),
        position: optionalNumber(body, 'position', { min: 0 }),
        lang: optionalString(body, 'lang', { maxLength: 32 }),
        cues: body.cues,
        markers: body.markers,
        mode: optionalString(body, 'mode', { maxLength: 16 }),
      });
      return c.json({ session }, 201);
    } catch (error) {
      if (error instanceof CastError) {
        return c.json({ error: { code: 'cast_failed', message: error.message } }, error.status as ContentfulStatusCode);
      }
      throw error;
    }
  });

  app.post('/api/cast/subtitles', requireAuth(), async c => {
    const auth = c.get('auth');
    const body = await readJsonBody(c, MAX_BODY);
    try {
      const sessionId = requiredString(body, 'sessionId', { maxLength: 128 });
      const result = await manager.updateSubtitles(auth.profileId, sessionId, body.cues, {
        reload: body.reload === true,
        ...(optionalString(body, 'lang', { maxLength: 32 }) ? { lang: optionalString(body, 'lang', { maxLength: 32 }) } : {}),
      });
      return c.json(result);
    } catch (error) {
      if (error instanceof CastError) {
        return c.json({ error: { code: 'cast_failed', message: error.message } }, error.status as ContentfulStatusCode);
      }
      throw error;
    }
  });

  app.post('/api/cast/skip', requireAuth(), async c => {
    const auth = c.get('auth');
    const body = await readJsonBody(c, 8192);
    try {
      const sessionId = requiredString(body, 'sessionId', { maxLength: 128 });
      return c.json(await manager.skip(auth.profileId, sessionId));
    } catch (error) {
      if (error instanceof CastError) {
        return c.json({ error: { code: 'cast_failed', message: error.message } }, error.status as ContentfulStatusCode);
      }
      throw error;
    }
  });

  app.post('/api/cast/seek', requireAuth(), async c => {
    const auth = c.get('auth');
    const body = await readJsonBody(c, 8192);
    try {
      const sessionId = requiredString(body, 'sessionId', { maxLength: 128 });
      const position = requiredNumber(body, 'position', { min: 0 });
      return c.json(await manager.seek(auth.profileId, sessionId, position));
    } catch (error) {
      if (error instanceof CastError) {
        return c.json({ error: { code: 'cast_failed', message: error.message } }, error.status as ContentfulStatusCode);
      }
      throw error;
    }
  });

  app.post('/api/cast/stop', requireAuth(), async c => {
    const auth = c.get('auth');
    const body: JsonObject = await readJsonBody(c, 8192);
    try {
      const sessionId = requiredString(body, 'sessionId', { maxLength: 128 });
      await manager.stop(auth.profileId, sessionId);
      return c.json({ ok: true });
    } catch (error) {
      if (error instanceof CastError) {
        return c.json({ error: { code: 'cast_failed', message: error.message } }, error.status as ContentfulStatusCode);
      }
      throw error;
    }
  });

  app.get('/api/cast/status', requireAuth(), async c => {
    const auth = c.get('auth');
    c.header('Cache-Control', 'private, no-store');
    const sessionId = c.req.query('sessionId');
    if (sessionId) {
      try {
        return c.json({ session: await manager.detail(auth.profileId, sessionId) });
      } catch (error) {
        if (error instanceof CastError) {
          return c.json({ error: { code: 'cast_failed', message: error.message } }, error.status as ContentfulStatusCode);
        }
        throw error;
      }
    }
    return c.json({ sessions: manager.list(auth.profileId) });
  });

  app.post('/api/cast/play', requireAuth(), async c => {
    const auth = c.get('auth');
    const body = await readJsonBody(c, 8192);
    try {
      const sessionId = requiredString(body, 'sessionId', { maxLength: 128 });
      return c.json(await manager.setPlayback(auth.profileId, sessionId, true));
    } catch (error) {
      if (error instanceof CastError) {
        return c.json({ error: { code: 'cast_failed', message: error.message } }, error.status as ContentfulStatusCode);
      }
      throw error;
    }
  });

  app.post('/api/cast/pause', requireAuth(), async c => {
    const auth = c.get('auth');
    const body = await readJsonBody(c, 8192);
    try {
      const sessionId = requiredString(body, 'sessionId', { maxLength: 128 });
      return c.json(await manager.setPlayback(auth.profileId, sessionId, false));
    } catch (error) {
      if (error instanceof CastError) {
        return c.json({ error: { code: 'cast_failed', message: error.message } }, error.status as ContentfulStatusCode);
      }
      throw error;
    }
  });

  // Chromecast receivers fetch the subtitle document directly; the random token is the capability.
  app.get('/api/cast/subtitles/:token', c => {
    const raw = c.req.param('token');
    const token = raw.endsWith('.vtt') ? raw.slice(0, -4) : raw;
    if (!/^[0-9a-f]{16,128}$/i.test(token)) return c.notFound();
    const vtt = manager.subtitleDocument(token);
    if (vtt === null) return c.notFound();
    c.header('Cache-Control', 'no-store');
    c.header('Access-Control-Allow-Origin', '*');
    return c.body(vtt, 200, { 'Content-Type': 'text/vtt; charset=utf-8' });
  });
}
