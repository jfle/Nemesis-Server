import type { MiddlewareHandler } from 'hono';
import type { Services } from '../services.js';
import { randomId } from '../util/ids.js';
import { unauthorized } from '../util/errors.js';
import type { AppEnv } from './context.js';

/** Injects per-request services and a correlation id. Register first. */
export function contextMiddleware(services: Services): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const requestId = c.req.header('x-request-id')?.slice(0, 128) ?? randomId('req');
    c.set('services', services);
    c.set('requestId', requestId);
    c.header('x-request-id', requestId);
    await next();
  };
}

/**
 * Requires an AtlasMedia access token. Profile scoping comes from the token, never
 * from a header or query parameter, so a client cannot address another
 * profile's data by guessing an id.
 */
export function requireAuth(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header('authorization') ?? '';
    if (!header.toLowerCase().startsWith('bearer ')) throw unauthorized('Missing bearer token');
    const token = header.slice(7).trim();
    if (!token) throw unauthorized('Missing bearer token');
    const auth = await c.get('services').auth.authenticate(token);
    c.set('auth', auth);
    await next();
  };
}
