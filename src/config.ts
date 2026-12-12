export interface ServerConfig {
  /** HMAC secret for Nemesis access tokens. Must be at least 32 chars. */
  tokenSecret: string;
  /** Access token lifetime in seconds. */
  accessTokenTtlSeconds: number;
  /** Refresh token lifetime in days (also the session lifetime, sliding). */
  refreshTokenTtlDays: number;
  /** Device-code lifetime in seconds. */
  deviceCodeTtlSeconds: number;
  /** Minimum polling interval advertised for device codes. */
  devicePollIntervalSeconds: number;
  /** Public base URL used to build device verification links. */
  publicBaseUrl: string;
  /**
   * Optional page that pairing QR codes and links open instead of
   * `${publicBaseUrl}/device`. On Home Assistant this is the add-on's panel in
   * the HA frontend (raw ingress URLs answer 401 without an ingress session);
   * the console there lists waiting devices with an Approve button.
   */
  pairingUrl: string | null;
  /** TMDB v4 read token (preferred) — never logged. */
  tmdbReadToken: string | null;
  /** TMDB v3 API key (fallback). */
  tmdbApiKey: string | null;
  tmdbBaseUrl: string;
  /** Public Cinemeta catalog base URL (no credentials), used to decode Stremio watched bitfields on import. */
  cinemetaBaseUrl: string;
  /** Metadata cache lifetime in seconds. */
  metadataCacheTtlSeconds: number;
  /** How far back continue-watching looks, in days. */
  continueWatchingDays: number;
  /** Maximum accepted JSON body size, in bytes. */
  maxBodyBytes: number;
  /**
   * When true, the server boots with development defaults instead of failing
   * on missing production configuration. Never enable in production.
   */
  allowInsecureConfig: boolean;
  /** Enables the in-process request limiter on auth and import endpoints. */
  rateLimitEnabled: boolean;
  /** Login and refresh attempts per minute, per client address. */
  rateLimitAuthPerMinute: number;
  /** Device-code polling attempts per minute, per client address. */
  rateLimitDevicePerMinute: number;
  /** Import requests per minute, per client address. */
  rateLimitImportPerMinute: number;
  /**
   * Maximum live TMDB lookups per Stremio import while resolving IMDb ids.
   * Cached lookups are free. Zero disables import-time resolution.
   */
  importTmdbLookupLimit: number;
  /** Trust the first `X-Forwarded-For` entry when there is no Cloudflare header. */
  trustProxy: boolean;
  /**
   * Serve the built-in browser console at `/`. Disable for API-only
   * deployments; the JSON service banner is returned instead.
   */
  consoleEnabled: boolean;
}

const DEFAULTS = {
  accessTokenTtlSeconds: 15 * 60,
  refreshTokenTtlDays: 30,
  deviceCodeTtlSeconds: 10 * 60,
  devicePollIntervalSeconds: 5,
  publicBaseUrl: 'http://localhost:8787',
  tmdbBaseUrl: 'https://api.themoviedb.org/3',
  cinemetaBaseUrl: 'https://v3-cinemeta.strem.io',
  metadataCacheTtlSeconds: 24 * 60 * 60,
  continueWatchingDays: 90,
  maxBodyBytes: 8 * 1024 * 1024,
  rateLimitAuthPerMinute: 10,
  rateLimitDevicePerMinute: 120,
  rateLimitImportPerMinute: 5,
  importTmdbLookupLimit: 200,
};

function intFromEnv(env: Record<string, string | undefined>, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${key} must be a positive number`);
  }
  return Math.floor(value);
}

function countFromEnv(env: Record<string, string | undefined>, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${key} must be zero or a positive number`);
  }
  return Math.floor(value);
}

function boolFromEnv(env: Record<string, string | undefined>, key: string, fallback: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

/**
 * Reads configuration from environment variables. Throws when a required
 * production secret is missing, unless insecure development mode is enabled.
 */
export function loadConfig(env: Record<string, string | undefined> = {}): ServerConfig {
  const allowInsecureConfig = boolFromEnv(env, 'NEMESIS_ALLOW_INSECURE_CONFIG', false);
  const tokenSecret = env.TOKEN_SECRET?.trim() ?? '';

  if (tokenSecret.length < 32 && !allowInsecureConfig) {
    throw new Error('TOKEN_SECRET must be at least 32 characters (set NEMESIS_ALLOW_INSECURE_CONFIG=1 for local development)');
  }

  return {
    tokenSecret: tokenSecret || 'dev-only-token-secret-not-for-production-use',
    accessTokenTtlSeconds: intFromEnv(env, 'ACCESS_TOKEN_TTL_SECONDS', DEFAULTS.accessTokenTtlSeconds),
    refreshTokenTtlDays: intFromEnv(env, 'REFRESH_TOKEN_TTL_DAYS', DEFAULTS.refreshTokenTtlDays),
    deviceCodeTtlSeconds: intFromEnv(env, 'DEVICE_CODE_TTL_SECONDS', DEFAULTS.deviceCodeTtlSeconds),
    devicePollIntervalSeconds: intFromEnv(env, 'DEVICE_POLL_INTERVAL_SECONDS', DEFAULTS.devicePollIntervalSeconds),
    publicBaseUrl: (env.PUBLIC_BASE_URL?.trim() || DEFAULTS.publicBaseUrl).replace(/\/+$/, ''),
    pairingUrl: env.PAIRING_URL?.trim() || null,
    tmdbReadToken: env.TMDB_READ_TOKEN?.trim() || null,
    tmdbApiKey: env.TMDB_API_KEY?.trim() || null,
    tmdbBaseUrl: (env.TMDB_BASE_URL?.trim() || DEFAULTS.tmdbBaseUrl).replace(/\/+$/, ''),
    cinemetaBaseUrl: (env.CINEMETA_BASE_URL?.trim() || DEFAULTS.cinemetaBaseUrl).replace(/\/+$/, ''),
    metadataCacheTtlSeconds: intFromEnv(env, 'METADATA_CACHE_TTL_SECONDS', DEFAULTS.metadataCacheTtlSeconds),
    continueWatchingDays: intFromEnv(env, 'CONTINUE_WATCHING_DAYS', DEFAULTS.continueWatchingDays),
    maxBodyBytes: intFromEnv(env, 'MAX_BODY_BYTES', DEFAULTS.maxBodyBytes),
    allowInsecureConfig,
    rateLimitEnabled: !boolFromEnv(env, 'RATE_LIMIT_DISABLED', false),
    rateLimitAuthPerMinute: intFromEnv(env, 'RATE_LIMIT_AUTH_PER_MINUTE', DEFAULTS.rateLimitAuthPerMinute),
    rateLimitDevicePerMinute: intFromEnv(env, 'RATE_LIMIT_DEVICE_PER_MINUTE', DEFAULTS.rateLimitDevicePerMinute),
    rateLimitImportPerMinute: intFromEnv(env, 'RATE_LIMIT_IMPORT_PER_MINUTE', DEFAULTS.rateLimitImportPerMinute),
    importTmdbLookupLimit: countFromEnv(env, 'IMPORT_TMDB_LOOKUP_LIMIT', DEFAULTS.importTmdbLookupLimit),
    trustProxy: boolFromEnv(env, 'TRUST_PROXY', false),
    consoleEnabled: boolFromEnv(env, 'NEMESIS_CONSOLE_ENABLED', true),
  };
}

/** Masks the capability token embedded in a Supervisor ingress URL. */
export function redactIngressToken(url: string): string {
  return url.replace(/(\/api\/hassio_ingress\/)[^/?#]+/, '$1<redacted>');
}

/**
 * Log-safe view of the configuration. The add-on log keeps the full public
 * URL (it is only readable by the Home Assistant administrator and the user
 * needs it to configure the player); responses to unauthenticated clients
 * pass `redactPublicUrl` so the ingress capability token is never served.
 */
export function describeConfig(
  config: ServerConfig,
  options: { redactPublicUrl?: boolean } = {},
): Record<string, unknown> {
  return {
    accessTokenTtlSeconds: config.accessTokenTtlSeconds,
    refreshTokenTtlDays: config.refreshTokenTtlDays,
    publicBaseUrl: options.redactPublicUrl ? redactIngressToken(config.publicBaseUrl) : config.publicBaseUrl,
    metadata: config.tmdbReadToken || config.tmdbApiKey ? 'configured' : 'disabled',
    cinemetaBaseUrl: config.cinemetaBaseUrl,
    importTmdbLookupLimit: config.tmdbReadToken || config.tmdbApiKey ? config.importTmdbLookupLimit : 0,
    rateLimit: config.rateLimitEnabled
      ? {
          authPerMinute: config.rateLimitAuthPerMinute,
          devicePerMinute: config.rateLimitDevicePerMinute,
          importPerMinute: config.rateLimitImportPerMinute,
          trustProxy: config.trustProxy,
        }
      : 'disabled',
    allowInsecureConfig: config.allowInsecureConfig,
    console: config.consoleEnabled ? 'enabled' : 'disabled',
  };
}
