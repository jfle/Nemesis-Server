import type { App } from '../http/context.js';
import { servicesOf } from '../http/context.js';
import { readJsonBody } from '../http/body.js';
import { notFound } from '../util/errors.js';
import { optionalString, requiredString } from '../util/validate.js';

/**
 * Development-only login used by the browser console.
 *
 * Registered unconditionally so the route table does not change with
 * configuration, but it answers 404 — the same body the framework's not-found
 * handler returns — unless `NEMESIS_ALLOW_INSECURE_CONFIG=1`. Production
 * deployments therefore expose no password-less login.
 */
export function registerDevRoutes(app: App): void {
  app.post('/api/dev/login', async (c) => {
    const services = servicesOf(c);
    if (!services.config.allowInsecureConfig) {
      throw notFound('Route not found');
    }

    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const result = await services.auth.loginAsDev({
      sub: requiredString(body, 'sub', { maxLength: 255 }),
      email: optionalString(body, 'email', { maxLength: 320 }),
      name: optionalString(body, 'name', { maxLength: 80 }),
      profileId: optionalString(body, 'profileId', { maxLength: 64 }),
      deviceName: 'dev-console',
      platform: 'web',
    });
    return c.json(result);
  });
}
