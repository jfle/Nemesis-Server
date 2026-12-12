import type { Context, Hono } from 'hono';
import type { Services } from '../services.js';
import type { AuthContext } from '../types.js';

/** Identity Supervisor forwards for ingress sessions (see http/ingress.ts). */
export interface TrustedIngressUser {
  id: string;
  username: string | null;
  displayName: string | null;
}

export interface AppEnv {
  Variables: {
    auth: AuthContext;
    services: Services;
    requestId: string;
    ingressUser?: TrustedIngressUser;
  };
}

export type App = Hono<AppEnv>;
export type AppContext = Context<AppEnv>;

export function authOf(c: AppContext): AuthContext {
  return c.get('auth');
}

export function servicesOf(c: AppContext): Services {
  return c.get('services');
}

export function ingressUserOf(c: AppContext): TrustedIngressUser | null {
  return c.get('ingressUser') ?? null;
}
