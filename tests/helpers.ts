import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerConfig } from '../src/config.js';
import { applyMigrations, loadMigrations } from '../src/db/migrate.js';
import { SqliteDatabase } from '../src/db/sqlite.js';
import { createServices } from '../src/services.js';
import type { Services } from '../src/services.js';
import type { App, TrustedIngressUser } from '../src/http/context.js';
import { buildApp } from '../src/app.js';
import { randomId } from '../src/util/ids.js';
import { signHs256 } from '../src/util/jwt.js';
import { addDays, nowIso } from '../src/util/time.js';

const here = dirname(fileURLToPath(import.meta.url));
export const migrationsDir = resolve(here, '../migrations');

export function testConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    tokenSecret: 'test-token-secret-that-is-long-enough-1234',
    accessTokenTtlSeconds: 900,
    refreshTokenTtlDays: 30,
    deviceCodeTtlSeconds: 600,
    devicePollIntervalSeconds: 5,
    publicBaseUrl: 'https://nemesis.test',
    pairingUrl: null,
    tmdbReadToken: null,
    tmdbApiKey: null,
    tmdbBaseUrl: 'https://api.themoviedb.org/3',
    deepseekApiKey: null,
    deepseekModel: 'deepseek-flash',
    cinemetaBaseUrl: 'https://v3-cinemeta.strem.io',
    metadataCacheTtlSeconds: 3600,
    continueWatchingDays: 90,
    maxBodyBytes: 8 * 1024 * 1024,
    allowInsecureConfig: true,
    // Tests issue far more requests than a real client; limiter tests opt in.
    rateLimitEnabled: false,
    rateLimitAuthPerMinute: 10,
    rateLimitDevicePerMinute: 120,
    rateLimitImportPerMinute: 5,
    // Tests are offline by default; only fixtures that stub TMDB opt in.
    importTmdbLookupLimit: 0,
    trustProxy: false,
    consoleEnabled: true,
    remoteBaseUrl: null,
    ...overrides,
  };
}

export interface TestContext {
  db: SqliteDatabase;
  config: ServerConfig;
  services: Services;
  app: App;
  close(): Promise<void>;
}

export async function createTestContext(
  options: { config?: Partial<ServerConfig>; fetch?: typeof fetch; ingressUser?: TrustedIngressUser | null } = {},
): Promise<TestContext> {
  const db = new SqliteDatabase({ filename: ':memory:', memory: true });
  await applyMigrations(db, loadMigrations(migrationsDir));
  const config = testConfig(options.config);
  const services = createServices(db, config, { fetch: options.fetch });
  const app = buildApp({
    db,
    config,
    fetch: options.fetch,
    ingressUserResolver: options.ingressUser ? () => options.ingressUser! : undefined,
  });
  return {
    db,
    config,
    services,
    app,
    close: () => db.close(),
  };
}

export interface SeededAccount {
  profileId: string;
  subject: string;
  email: string;
  sessionId: string;
  token: string;
  headers: Record<string, string>;
}

/**
 * Creates a profile and a real session, then mints an access token with the
 * same payload shape the auth service issues. This keeps non-auth tests
 * focused while still exercising the real bearer-token middleware.
 */
export async function seedAccount(
  services: Services,
  config: ServerConfig,
  options: { name?: string; subject?: string; email?: string } = {},
): Promise<SeededAccount> {
  const subject = options.subject ?? 'local-sub-1';
  const email = options.email ?? 'viewer@example.com';
  const profile = await services.auth.createProfile({
    name: options.name ?? 'Test Viewer',
    subject,
    email,
    makeDefault: true,
  });

  const sessionId = randomId('ses');
  const now = new Date();
  await services.db.execute(
    `INSERT INTO sessions (id, profile_id, subject, email, device_name, platform, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, 'test', 'test', ?, ?, ?)`,
    [sessionId, profile.id, subject, email, nowIso(now), nowIso(now), addDays(nowIso(now), 30)],
  );

  const issuedAt = Math.floor(now.getTime() / 1000);
  const token = await signHs256(
    {
      iss: 'nemesis',
      typ: 'access',
      sub: subject,
      pid: profile.id,
      sid: sessionId,
      jti: randomId('at'),
      email,
      iat: issuedAt,
      exp: issuedAt + config.accessTokenTtlSeconds,
    },
    config.tokenSecret,
  );

  return {
    profileId: profile.id,
    subject,
    email,
    sessionId,
    token,
    headers: { authorization: `Bearer ${token}` },
  };
}

/**
 * Mints an access token for an existing profile under another subject, so a
 * test can act as a member (role `member`) of a profile it did not create.
 * The membership row must already exist.
 */
export async function memberAccount(
  services: Services,
  config: ServerConfig,
  profileId: string,
  subject: string,
): Promise<Record<string, string>> {
  const sessionId = randomId('ses');
  const now = new Date();
  await services.db.execute(
    `INSERT INTO sessions (id, profile_id, subject, email, device_name, platform, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, NULL, 'test', 'test', ?, ?, ?)`,
    [sessionId, profileId, subject, nowIso(now), nowIso(now), addDays(nowIso(now), 30)],
  );

  const issuedAt = Math.floor(now.getTime() / 1000);
  const token = await signHs256(
    {
      iss: 'nemesis',
      typ: 'access',
      sub: subject,
      pid: profileId,
      sid: sessionId,
      jti: randomId('at'),
      iat: issuedAt,
      exp: issuedAt + config.accessTokenTtlSeconds,
    },
    config.tokenSecret,
  );
  return { authorization: `Bearer ${token}` };
}

export async function jsonRequest(
  app: App,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  let body: string | undefined;
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.body);
  }
  const response = await app.request(path, { method: init.method ?? 'GET', headers, body });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
