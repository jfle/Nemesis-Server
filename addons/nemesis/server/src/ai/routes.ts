import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import { forbidden, HttpError } from '../util/errors.js';
import { AiService } from './service.js';

export function registerAiRoutes(app: App, ai: AiService): void {
  app.get('/api/ai', requireAuth(), async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(await ai.summary(authOf(c).profileId, authOf(c).role === 'owner'));
  });

  app.get('/api/ai/config', requireAuth(), async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({ error: { message: 'Update AtlasMedia Player to translate through the server.' } }, 410);
  });

  app.put('/api/ai', requireAuth(), async c => {
    if (authOf(c).role !== 'owner') throw forbidden('Only a profile owner can edit translation providers.');
    c.header('Cache-Control', 'private, no-store');
    const body = await readJsonBody(c, servicesOf(c).config.maxBodyBytes);
    return c.json(await ai.update(authOf(c).profileId, body));
  });

  app.post('/api/ai/translate', requireAuth(), async c => {
    const body = await readJsonBody(c, servicesOf(c).config.maxBodyBytes);
    const lines = Array.isArray(body.lines) ? body.lines : null;
    const language = typeof body.language === 'string' ? body.language.trim() : '';
    if (!lines || lines.length > 4000 || lines.some(line => typeof line !== 'string' || line.length > 2000)) {
      return c.json({ error: { message: 'lines must be up to 4000 subtitle strings.' } }, 400);
    }
    if (!language || language.length > 40) return c.json({ error: { message: 'Choose a target language.' } }, 400);
    c.header('Cache-Control', 'private, no-store');
    try {
      return c.json({ lines: await ai.translate(authOf(c).profileId, lines as string[], language, c.req.raw.signal) });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      return c.json({ error: { code: 'translation_failed', message: 'Server translation failed. Check the provider configuration and try again.' } }, 502);
    }
  });
}
