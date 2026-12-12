import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import { assertSettingsObject } from './service.js';

export function registerSettingsRoutes(app: App): void {
  app.get('/api/settings', requireAuth(), async (c) => {
    const services = servicesOf(c);
    return c.json(await services.settings.get(authOf(c).profileId));
  });

  app.put('/api/settings', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    return c.json(await services.settings.put(authOf(c).profileId, assertSettingsObject(body.settings)));
  });

  app.patch('/api/settings', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    return c.json(await services.settings.patch(authOf(c).profileId, assertSettingsObject(body.settings)));
  });
}
