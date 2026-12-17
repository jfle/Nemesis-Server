import { parseEncryptionKey } from './util/secretbox.js';

export interface ServerConfig {
  /** HMAC secret for AtlasMedia access tokens. Must be at least 32 chars. */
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
  /** Home-network base URL that Cast devices can fetch (derived by the add-on). */
  castBaseUrl?: string | null;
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
  /**
   * DeepSeek API key for subtitle translation. Set once on the server (the
   * add-on's `deepseek_api_key` option) so players and browser clients do not
   * each need their own key. Never logged or sent to clients.
   */
  deepseekApiKey: string | null;
  /** DeepSeek model used for subtitle translation. */
  deepseekModel: string;
  translationProviders?: string | null;
  /**
   * 32-byte base64url key that encrypts secrets stored in the database (profile
   * translation API keys). Independent of `tokenSecret`. Null leaves them as before.
   */
  dataEncryptionKey?: string | null;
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
  /**
   * Address players use from outside the home network, e.g.
   * `https://nemesis.example.dyndns.org:8788` or `https://203.0.113.7:8788`.
   * Built from PUBLIC_HOST and PUBLIC_PORT (or REMOTE_BASE_URL). Null when
   * remote access is not configured. Handed to paired players only.
   */
  remoteBaseUrl: string | null;
  /** How players should trust the remote listener's certificate; set at startup. */
  remoteTls?: RemoteTlsInfo | null;
  /**
   * Marks the hardened app served on the public HTTPS port: no dev login,
   * no console, no ingress sign-in, rate limits always on.
   */
  publicListener?: boolean;
  /** Requests per minute per client address on the public HTTPS port. */
  rateLimitPublicPerMinute?: number;
  /** Failed sign-ins (401 answers) per minute per client address on the public HTTPS port. */
  rateLimitPublicAuthFailuresPerMinute?: number;
}

export interface RemoteTlsInfo {
  /**
   * `public-ca`: the certificate chains to a public CA (Let's Encrypt), so
   * normal TLS validation applies. `pinned`: self-signed; the player must
   * accept exactly the certificate whose SHA-256 is `certSha256`.
   */
  trust: 'public-ca' | 'pinned';
  /** SHA-256 of the DER certificate, lowercase hex without separators. */
  certSha256: string;
  /** SHA-256 of the DER SubjectPublicKeyInfo, base64 (OkHttp `sha256/...` pin). */
  spkiSha256: string;
  /** Certificate expiry, ISO 8601. */
  notAfter: string;
}

/**
 * Builds the remote base URL from a host (DNS name or IP literal) and port.
 * Returns null when the host is empty; throws on anything that is not a
 * plain host so a typo cannot smuggle a path or credentials into the URL.
 */
export function buildRemoteBaseUrl(host: string | undefined, port: number): string | null {
  let value = host?.trim() ?? '';
  if (!value) return null;
  value = value.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const ipv6 = value.replace(/^\[|\]$/g, '');
  if (ipv6.includes(':')) {
    if (!/^[0-9a-f:.]+$/i.test(ipv6)) throw new Error('PUBLIC_HOST must be a host name or IP address');
    value = `[${ipv6.toLowerCase()}]`;
  } else if (!/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*$/i.test(value)) {
    throw new Error('PUBLIC_HOST must be a host name or IP address');
  } else {
    value = value.toLowerCase();
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PUBLIC_PORT must be 1-65535');
  return port === 443 ? `https://${value}` : `https://${value}:${port}`;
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
  rateLimitPublicPerMinute: 600,
  rateLimitPublicAuthFailuresPerMinute: 20,
  publicPort: 8788,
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

  const dataEncryptionKey = env.DATA_ENCRYPTION_KEY?.trim() ?? '';
  if (dataEncryptionKey) parseEncryptionKey(dataEncryptionKey);

  return {
    tokenSecret: tokenSecret || 'dev-only-token-secret-not-for-production-use',
    accessTokenTtlSeconds: intFromEnv(env, 'ACCESS_TOKEN_TTL_SECONDS', DEFAULTS.accessTokenTtlSeconds),
    refreshTokenTtlDays: intFromEnv(env, 'REFRESH_TOKEN_TTL_DAYS', DEFAULTS.refreshTokenTtlDays),
    deviceCodeTtlSeconds: intFromEnv(env, 'DEVICE_CODE_TTL_SECONDS', DEFAULTS.deviceCodeTtlSeconds),
    devicePollIntervalSeconds: intFromEnv(env, 'DEVICE_POLL_INTERVAL_SECONDS', DEFAULTS.devicePollIntervalSeconds),
    publicBaseUrl: (env.PUBLIC_BASE_URL?.trim() || DEFAULTS.publicBaseUrl).replace(/\/+$/, ''),
    castBaseUrl: env.NEMESIS_LAN_URL?.trim().replace(/\/+$/, '') || env.CAST_BASE_URL?.trim().replace(/\/+$/, '') || null,
    pairingUrl: env.PAIRING_URL?.trim() || null,
    tmdbReadToken: env.TMDB_READ_TOKEN?.trim() || null,
    tmdbApiKey: env.TMDB_API_KEY?.trim() || null,
    tmdbBaseUrl: (env.TMDB_BASE_URL?.trim() || DEFAULTS.tmdbBaseUrl).replace(/\/+$/, ''),
    deepseekApiKey: env.DEEPSEEK_API_KEY?.trim() || null,
    deepseekModel: env.DEEPSEEK_MODEL?.trim() || 'deepseek-flash',
    translationProviders: env.TRANSLATION_PROVIDERS?.trim() || null,
    dataEncryptionKey: dataEncryptionKey || null,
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
    remoteBaseUrl: env.REMOTE_BASE_URL?.trim()
      ? env.REMOTE_BASE_URL.trim().replace(/\/+$/, '')
      : buildRemoteBaseUrl(env.PUBLIC_HOST, intFromEnv(env, 'PUBLIC_PORT', DEFAULTS.publicPort)),
    remoteTls: null,
    rateLimitPublicPerMinute: intFromEnv(env, 'RATE_LIMIT_PUBLIC_PER_MINUTE', DEFAULTS.rateLimitPublicPerMinute),
    rateLimitPublicAuthFailuresPerMinute: intFromEnv(
      env,
      'RATE_LIMIT_PUBLIC_AUTH_FAILURES_PER_MINUTE',
      DEFAULTS.rateLimitPublicAuthFailuresPerMinute,
    ),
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
    translation: (config.translationProviders || config.deepseekApiKey) ? 'configured' : 'disabled',
    storedSecrets: config.dataEncryptionKey ? 'encrypted' : 'plaintext',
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
    // Only whether remote access is on: the address itself goes to paired players.
    remoteAccess: config.remoteBaseUrl ? (config.remoteTls?.trust ?? 'configured') : 'disabled',
  };
}

/**
 * Configuration for the app served on the public HTTPS port. Whatever the
 * LAN listener allows, the internet-facing one never offers the dev login
 * or the console, never trusts proxy headers, and always rate-limits.
 */
export function publicListenerConfig(config: ServerConfig): ServerConfig {
  return {
    ...config,
    allowInsecureConfig: false,
    consoleEnabled: false,
    rateLimitEnabled: true,
    trustProxy: false,
    publicListener: true,
  };
}

/** Lowercase hex SHA-256 as uppercase colon-separated pairs (AB:CD:...). */
export function formatFingerprint(hex: string): string {
  return (hex.toUpperCase().match(/../g) ?? []).join(':');
}

/** What paired players are told about reaching this server from outside the LAN. */
export function remoteAccessInfo(config: ServerConfig): Record<string, unknown> | null {
  if (!config.remoteBaseUrl) return null;
  const tls = config.remoteTls ?? null;
  return {
    url: config.remoteBaseUrl,
    trust: tls?.trust ?? 'public-ca',
    certSha256: tls?.trust === 'pinned' ? tls.certSha256 : null,
    spkiSha256: tls?.trust === 'pinned' ? tls.spkiSha256 : null,
    // The form the player shows before trusting the certificate: AB:CD:...
    fingerprint: tls?.trust === 'pinned' ? formatFingerprint(tls.certSha256) : null,
    notAfter: tls?.notAfter ?? null,
  };
}
