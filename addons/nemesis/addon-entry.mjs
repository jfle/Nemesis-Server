// Home Assistant add-on entry wrapper for nemesis-server.
//
// Reads add-on options from /data/options.json (written by the HA
// Supervisor), maps them to the environment variables the server reads,
// seeds the database from /config/nemesis.db on first start if present,
// ensures a persistent TOKEN_SECRET, then imports the compiled server.
// The server's own signal handling (SIGTERM/SIGINT graceful shutdown)
// applies because we import it in-process.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

/** Container port of the remote-access HTTPS listener (mapped in config.yaml). */
const REMOTE_CONTAINER_PORT = '8788';

/** A bare file name inside /ssl; anything with a path is refused. */
function sslFile(name, fallback) {
  const value = typeof name === 'string' && name.trim() !== '' ? name.trim() : fallback;
  if (!/^[A-Za-z0-9._-]+$/.test(value) || value.startsWith('.')) {
    throw new Error(`ssl file name "${value}" must be a plain file name inside /ssl`);
  }
  return `/ssl/${value}`;
}

/**
 * Picks the certificate for remote access: the Let's Encrypt / DuckDNS files
 * in /ssl when both exist, otherwise a self-signed certificate made once and
 * kept in /data/tls (players pin it, so it must not change on restart).
 */
function remoteCertificate(options, host) {
  const certFile = sslFile(options.ssl_certfile, 'fullchain.pem');
  const keyFile = sslFile(options.ssl_keyfile, 'privkey.pem');
  if (existsSync(certFile) && existsSync(keyFile)) {
    console.log(`[nemesis-addon] Remote access uses the certificate in ${certFile}`);
    return { certFile, keyFile };
  }
  const dir = '/data/tls';
  const selfCert = `${dir}/cert.pem`;
  const selfKey = `${dir}/key.pem`;
  if (!existsSync(selfCert) || !existsSync(selfKey)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const isIp = /^[0-9.]+$/.test(host) || host.includes(':');
    const san = isIp ? `IP:${host.replace(/^\[|\]$/g, '')}` : `DNS:${host}`;
    execFileSync(
      'openssl',
      [
        'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
        '-days', '3650', '-subj', '/CN=Nemesis Server', '-addext', `subjectAltName=${san}`,
        '-keyout', selfKey, '-out', selfCert,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    console.log('[nemesis-addon] No certificate in /ssl; created a self-signed one in /data/tls (players pin it)');
  } else {
    console.log('[nemesis-addon] Remote access uses the self-signed certificate in /data/tls');
  }
  return { certFile: selfCert, keyFile: selfKey };
}

function readOptions() {
  try {
    const raw = readFileSync('/data/options.json', 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function setIfUnset(name, value) {
  if (process.env[name] === undefined || process.env[name] === '') {
    process.env[name] = value;
  }
}

function setFromOption(envName, optionValue) {
  if (typeof optionValue === 'string' && optionValue.trim() !== '') {
    setIfUnset(envName, optionValue);
  }
}

/** This add-on's slug as Supervisor reports it; set by fetchSupervisorIngressPath. */
let addonSlug = null;

/**
 * This add-on's Supervisor ingress path (e.g. /api/hassio_ingress/<token>),
 * via the token-authenticated Supervisor HTTP API, falling back to the
 * local Supervisor Unix socket. Returns null when neither is reachable.
 */
async function fetchSupervisorIngressPath() {
  const token = process.env.SUPERVISOR_TOKEN;
  if (token) {
    try {
      const response = await fetch('http://supervisor/addons/self/info', {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        const body = await response.json();
        if (typeof body?.data?.slug === 'string') addonSlug = body.data.slug;
        const path = body?.data?.ingress_url || body?.data?.ingress_entry;
        if (typeof path === 'string' && path.startsWith('/')) return path.replace(/\/+$/, '');
      }
    } catch {
      // Fall through to the socket attempt.
    }
  }
  try {
    const { request } = await import('node:http');
    return await new Promise((resolve) => {
      const req = request(
        { socketPath: '/run/supervisor/api/supervisor.sock', path: '/addons/self/info', method: 'GET', timeout: 3000 },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data);
              if (typeof parsed?.data?.slug === 'string') addonSlug = parsed.data.slug;
              const path = parsed?.data?.ingress_url || parsed?.data?.ingress_entry;
              resolve(typeof path === 'string' && path.startsWith('/') ? path.replace(/\/+$/, '') : null);
            } catch {
              resolve(null);
            }
          });
        },
      );
      req.on('error', () => resolve(null));
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.end();
    });
  } catch {
    return null;
  }
}

try {
  mkdirSync('/data', { recursive: true });

  const options = readOptions();

  // Seed database pickup: only on first start, and never overwrite an
  // existing persistent database.
  if (!existsSync('/data/nemesis.db') && existsSync('/config/nemesis.db')) {
    copyFileSync('/config/nemesis.db', '/data/nemesis.db');
    console.log('[nemesis-addon] Seeded database: copied /config/nemesis.db to /data/nemesis.db');
  }

  // Env mapping from add-on options (only when not already set in the
  // environment, so Docker/compose env always wins).
  setFromOption('TMDB_READ_TOKEN', options.tmdb_read_token);
  setFromOption('PUBLIC_BASE_URL', options.public_base_url);

  // Nabu Casa HTTPS: when no explicit public_base_url is set, derive it as
  // <nabu_casa_url origin> + <this add-on's Supervisor ingress path> so
  // pairing links, calendar subscription URLs and player connections use
  // the encrypted Home Assistant Cloud remote-UI URL instead of LAN HTTP.
  // The ingress path is looked up live, so it stays correct across
  // reinstalls (tokens rotate on reinstall). The derived URL itself is
  // never logged (the ingress token is a capability secret).
  if (!process.env.PUBLIC_BASE_URL && typeof options.nabu_casa_url === 'string' && options.nabu_casa_url.trim() !== '') {
    const origin = options.nabu_casa_url.trim().replace(/\/+$/, '');
    const ingressPath = await fetchSupervisorIngressPath();
    if (ingressPath) {
      process.env.PUBLIC_BASE_URL = origin + ingressPath;
      console.log('[nemesis-addon] PUBLIC_BASE_URL derived from Nabu Casa origin + Supervisor ingress path');
      // A raw ingress URL answers 401 in a browser that has no Home Assistant
      // ingress session (a phone that just scanned the TV's QR code). Pairing
      // links open the add-on's panel in the HA frontend instead: it signs the
      // user in, opens the console, and the console lists the waiting device.
      if (addonSlug && !process.env.PAIRING_URL) {
        process.env.PAIRING_URL = `${origin}/${addonSlug}`;
        console.log('[nemesis-addon] Pairing links open the Home Assistant panel of this add-on');
      }
    } else {
      process.env.PUBLIC_BASE_URL = origin;
      console.warn('[nemesis-addon] WARNING: could not read Supervisor ingress path; PUBLIC_BASE_URL set to the Nabu Casa origin only (pairing links may not route to this add-on)');
    }
  }

  if (options.allow_insecure_config === true) {
    setIfUnset('NEMESIS_ALLOW_INSECURE_CONFIG', '1');
  }
  if (options.console_enabled === false) {
    setIfUnset('NEMESIS_CONSOLE_ENABLED', '0');
  }

  // TOKEN_SECRET: add-on option > persisted file > generate + persist.
  if (typeof options.token_secret === 'string' && options.token_secret.trim() !== '') {
    setIfUnset('TOKEN_SECRET', options.token_secret);
  } else if (!process.env.TOKEN_SECRET) {
    let persisted = '';
    try {
      persisted = readFileSync('/data/token_secret', 'utf8').trim();
    } catch {
      persisted = '';
    }
    if (persisted) {
      process.env.TOKEN_SECRET = persisted;
    } else {
      const generated = randomBytes(48).toString('base64url');
      writeFileSync('/data/token_secret', generated, { mode: 0o600 });
      process.env.TOKEN_SECRET = generated;
      console.log('[nemesis-addon] No token_secret configured; generated one and persisted it to /data/token_secret');
    }
  }

  // Remote access over a DynDNS name or static public IP: an HTTPS-only,
  // locked-down listener on container port 8788 for the router to forward.
  // The host itself is not logged.
  const publicHost = typeof options.public_host === 'string' ? options.public_host.trim() : '';
  if (publicHost) {
    try {
      const { certFile, keyFile } = remoteCertificate(options, publicHost.replace(/^https?:\/\//i, '').replace(/\/+$/, ''));
      setIfUnset('PUBLIC_HOST', publicHost);
      setIfUnset('PUBLIC_PORT', String(Number.isInteger(options.public_port) ? options.public_port : 8788));
      setIfUnset('PUBLIC_HTTPS_PORT', REMOTE_CONTAINER_PORT);
      setIfUnset('TLS_CERT_FILE', certFile);
      setIfUnset('TLS_KEY_FILE', keyFile);
    } catch (error) {
      console.error('[nemesis-addon] Remote access is off:', error instanceof Error ? error.message : error);
    }
  }

  setIfUnset('NEMESIS_DB_PATH', '/data/nemesis.db');
  setIfUnset('PORT', '8787');
  setIfUnset('HOST', '0.0.0.0');

  await import('./dist/entries/node.js');
} catch (error) {
  console.error('Failed to start nemesis-server (add-on entry):', error);
  process.exitCode = 1;
}
