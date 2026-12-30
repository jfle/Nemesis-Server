import { Operations } from '../homeassistant/operations.js';
import { attachControl } from '../homeassistant/control.js';
import { registerPlayerSource } from './player-source.js';
import { registerStreams, prepareCastStream, castableEntry, entryOpen, closeEntry } from './streams.js';
import { registerCastRoutes } from './cast.js';
import { CastDiscovery, localLanIp } from '../cast/discovery.js';
import { CastManager } from '../cast/manager.js';
import { LogStore, logAccessToken, LOG_RETENTION_DAYS } from '../logs/store.js';
import { setLogStore, logError } from '../logs/index.js';
import { registerLogRoutes, registerLogReadRoutes } from '../logs/routes.js';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { readFileSync, mkdirSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import type { Server as HttpsServer } from 'node:https';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../app.js';
import { userFromIngressHeaders } from '../http/ingress.js';
import { describeConfig, loadConfig, publicListenerConfig } from '../config.js';
import { loadTlsMaterial } from './tls.js';
import type { TlsMaterial } from './tls.js';
import { migrate } from '../db/migrate.js';
import { SqliteDatabase } from '../db/sqlite.js';
import { createServices } from '../services.js';
import { VERSION } from '../version.js';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, '../../migrations');

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const databasePath = process.env.NEMESIS_DB_PATH?.trim() || resolve(process.cwd(), 'data/nemesis.db');
  mkdirSync(dirname(databasePath), { recursive: true });

  const db = new SqliteDatabase({ filename: databasePath });
  const applied = await migrate(db, migrationsDir);
  if (applied.length > 0) console.log(`Applied migrations: ${applied.join(', ')}`);

  // Persistent structured logs: player diagnostics, translation/stream/sync/cast errors, 5-day retention.
  const logDir = process.env.NEMESIS_LOG_DIR?.trim() || resolve(dirname(databasePath), 'logs');
  const logStore = new LogStore({ dir: logDir, retentionDays: LOG_RETENTION_DAYS });
  await logStore.init();
  setLogStore(logStore);
  const logToken = logAccessToken(logDir, process.env.NEMESIS_LOG_TOKEN);
  process.on('uncaughtExceptionMonitor', error => logError('server', 'Uncaught exception', error));

  // Remote access (DynDNS name or static public IP): a second, TLS-only
  // listener for the router to forward. Read the certificate before the
  // apps are built so pairing can hand players its fingerprint.
  const publicPort = Number(process.env.PUBLIC_HTTPS_PORT ?? 0);
  const certFile = process.env.TLS_CERT_FILE?.trim();
  const keyFile = process.env.TLS_KEY_FILE?.trim();
  let tls: TlsMaterial | null = null;
  if (publicPort > 0 && certFile && keyFile) {
    tls = loadTlsMaterial(certFile, keyFile);
    config.remoteTls = tls.info;
  } else if (config.remoteBaseUrl) {
    console.warn('Remote access address is set but the HTTPS port or certificate is missing; not listening for remote players.');
    config.remoteBaseUrl = null;
  }

  const app = buildApp({
    db,
    config,
    // Home Assistant ingress: Supervisor is the only trusted source of
    // X-Remote-User-* identity headers (see http/ingress.ts).
    ingressUserResolver: (c) =>
      userFromIngressHeaders(
        (name) => c.req.header(name),
        getConnInfo(c).remote.address,
      ),
  });
  // Home network listener only: the remote-access app below never gets it.
  registerPlayerSource(app);
  registerLogRoutes(app, logStore);
  const operations = new Operations(db, !!process.env.NEMESIS_HA_SOCKET || config.allowInsecureConfig);
  await operations.init();
  operations.register(app);
  if (config.consoleEnabled) {
    registerStreams(app);
    for (const [path,file] of [['/hls.min.js','hls.js/dist/hls.min.js'],['/dash.min.js','dashjs/dist/legacy/umd/dash.all.min.js']] as const) {
      const code=readFileSync(resolve(here,'../../node_modules',file),'utf8');
      app.get(path,c=>c.body(code,200,{'Content-Type':'application/javascript','Cache-Control':'private, max-age=3600'}));
    }
  }
  const castDiscovery = new CastDiscovery(process.env);
  const derivedLanUrl = localLanIp() ? `http://${localLanIp()}:${Number(process.env.PORT ?? 8787)}` : config.publicBaseUrl;
  const castBaseUrl = config.castBaseUrl || derivedLanUrl;
  const castManager = new CastManager({
    discovery: castDiscovery,
    baseUrl: () => castBaseUrl,
    entryExists: entryOpen,
    closeEntry,
    prepareMedia: (profileId, input) => prepareCastStream(profileId, input),
    castable: castableEntry,
  });
  registerCastRoutes(app, castManager);
  registerLogReadRoutes(app, logStore, logToken);
  const logLink = `${castBaseUrl}/logs?token=${logToken}`;
  const port = Number(process.env.PORT ?? 8787);
  const hostname = process.env.HOST ?? '0.0.0.0';

  const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(`nemesis-server ${VERSION} listening on http://${info.address}:${info.port}`);
    console.log('config', describeConfig(config));
    console.log(`database ${databasePath}`);
    console.log(`logs ${logDir} (${LOG_RETENTION_DAYS}-day retention)`);
    console.log(`AI log link ${logLink}`);
    if (config.allowInsecureConfig) {
      console.warn('NEMESIS_ALLOW_INSECURE_CONFIG is enabled: do not use this in production.');
    }
  });

  let publicServer: HttpsServer | null = null;
  let certReload: ReturnType<typeof setInterval> | null = null;
  if (tls && certFile && keyFile) {
    const publicConfig = publicListenerConfig(config);
    const publicApp = buildApp({ db, config: publicConfig });
    registerPlayerSource(publicApp);
    registerLogRoutes(publicApp, logStore);
    publicServer = serve(
      {
        fetch: publicApp.fetch,
        port: publicPort,
        hostname,
        createServer: createHttpsServer,
        serverOptions: { cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2' },
      },
      (info) => {
        console.log(`remote access: HTTPS on port ${info.port}, certificate ${config.remoteTls?.trust}, expires ${config.remoteTls?.notAfter}`);
      },
    ) as HttpsServer;
    // Let's Encrypt renewals rewrite the files; pick them up without a restart.
    let current = tls;
    certReload = setInterval(
      () => {
        try {
          const next = loadTlsMaterial(certFile, keyFile);
          if (next.cert === current.cert && next.key === current.key) return;
          publicServer?.setSecureContext({ cert: next.cert, key: next.key });
          config.remoteTls = next.info;
          publicConfig.remoteTls = next.info;
          current = next;
          console.log(`remote access: certificate reloaded, expires ${next.info.notAfter}`);
        } catch (error) {
          console.error('remote access: certificate reload failed:', error instanceof Error ? error.message : error);
        }
      },
      6 * 60 * 60 * 1000,
    );
    certReload.unref();
  }

  const services = createServices(db, config);
  const controlPath = process.env.NEMESIS_HA_SOCKET;
  const castBridge = async (request: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const command = typeof request.command === 'string' ? request.command : '';
    if (command === 'devices') return { devices: await castManager.devices(request.refresh === true) };
    const playerId = typeof request.player === 'string' ? request.player : '';
    if (command === 'start') {
      const authSessionId = typeof request.authSessionId === 'string' ? request.authSessionId : '';
      if (!authSessionId) return { error: 'The AtlasMedia player is offline. Open it and try again.' };
      const row = await services.db.queryOne<{ profile_id: string }>(
        "SELECT profile_id FROM sessions WHERE id=? AND revoked_at IS NULL", [authSessionId]);
      if (!row) return { error: 'The AtlasMedia player is not signed in.' };
      try {
        const session = await castManager.startFromMedia(row.profile_id, {
          id: typeof request.id === 'string' ? request.id : '',
          ...(typeof request.type === 'string' ? { type: request.type } : {}),
          position: typeof request.position === 'number' && Number.isFinite(request.position) ? request.position : 0,
          ...(typeof request.title === 'string' ? { title: request.title } : {}),
          ...(typeof request.device === 'string' ? { device: request.device } : {}),
          ...(typeof request.mode === 'string' ? { mode: request.mode } : {}),
          ...(playerId ? { playerId } : {}),
        });
        return { session };
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Could not start casting.' };
      }
    }
    if (command === 'stop') {
      const sessionId = typeof request.sessionId === 'string' ? request.sessionId
        : typeof request.session_id === 'string' ? request.session_id : undefined;
      return castManager.stopForPlayer(playerId, sessionId);
    }
    if (command === 'status') {
      return { sessions: playerId ? castManager.listForPlayer(playerId) : [] };
    }
    return { error: 'Unknown cast command.' };
  };
  const closeControl = attachControl(server as import('node:http').Server, controlPath, token => services.auth.authenticate(token), operations, undefined, castBridge);
  const backfillImdb = (): void => {
    void services.importer
      .backfillImdbIds(500)
      .then(({ updated }) => {
        if (updated > 0) console.log(`Added IMDb ids to ${updated} library item(s)`);
      })
      .catch((error: unknown) => {
        console.error('IMDb backfill failed:', error instanceof Error ? error.message : error);
      });
  };
  setTimeout(backfillImdb, 15_000).unref();
  const housekeeping = setInterval(
    () => {
      void services.auth.cleanup().catch((error: unknown) => {
        console.error('Housekeeping failed:', error instanceof Error ? error.message : error);
      });
      backfillImdb();
    },
    6 * 60 * 60 * 1000,
  );
  housekeeping.unref();

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down`);
    clearInterval(housekeeping);
    if (certReload) clearInterval(certReload);
    publicServer?.close();
    castManager.shutdown();
    setLogStore(null);
    closeControl?.();
    server.close(() => {
      void db.close().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
  console.error('Failed to start nemesis-server:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
