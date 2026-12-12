import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { ServerConfig } from '../config.js';
import { D1SqlDatabase } from '../db/d1.js';
import type { D1DatabaseLike } from '../db/d1.js';
import { createServices } from '../services.js';
import type { App } from '../http/context.js';

/**
 * Cloudflare Worker bindings. Secrets are Worker secrets, never committed.
 * D1 is the only required binding; everything else is configuration.
 */
export interface Env {
  DB: D1DatabaseLike;
  TOKEN_SECRET: string;
  PUBLIC_BASE_URL?: string;
  TMDB_READ_TOKEN?: string;
  TMDB_API_KEY?: string;
  TMDB_BASE_URL?: string;
  ACCESS_TOKEN_TTL_SECONDS?: string;
  REFRESH_TOKEN_TTL_DAYS?: string;
  DEVICE_CODE_TTL_SECONDS?: string;
  DEVICE_POLL_INTERVAL_SECONDS?: string;
  METADATA_CACHE_TTL_SECONDS?: string;
  CONTINUE_WATCHING_DAYS?: string;
  MAX_BODY_BYTES?: string;
  NEMESIS_ALLOW_INSECURE_CONFIG?: string;
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

let cache: { key: string; app: App } | null = null;

function asVars(env: Env): Record<string, string | undefined> {
  return env as unknown as Record<string, string | undefined>;
}

function appFor(env: Env): App {
  const key = JSON.stringify([
    env.TOKEN_SECRET?.slice(0, 8),
    env.PUBLIC_BASE_URL,
    Boolean(env.TMDB_READ_TOKEN || env.TMDB_API_KEY),
    env.ACCESS_TOKEN_TTL_SECONDS,
    env.METADATA_CACHE_TTL_SECONDS,
    env.CONTINUE_WATCHING_DAYS,
  ]);
  if (cache && cache.key === key) return cache.app;

  const config: ServerConfig = loadConfig(asVars(env));
  const app = buildApp({ db: new D1SqlDatabase(env.DB), config });
  cache = { key, app };
  return app;
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContextLike): Promise<Response> {
    return appFor(env).fetch(request);
  },

  async scheduled(_event: unknown, env: Env, ctx: ExecutionContextLike): Promise<void> {
    const config = loadConfig(asVars(env));
    const services = createServices(new D1SqlDatabase(env.DB), config);
    ctx.waitUntil(services.auth.cleanup());
  },
};
