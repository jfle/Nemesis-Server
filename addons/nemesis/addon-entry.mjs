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

/**
 * GET a Supervisor API path with the add-on's token, falling back to the
 * local Supervisor Unix socket. Returns the `data` object or null.
 */
async function supervisorGet(path) {
  const token = process.env.SUPERVISOR_TOKEN;
  if (token) {
    try {
      const response = await fetch(`http://supervisor${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        const body = await response.json();
        if (body?.data && typeof body.data === 'object') return body.data;
      }
    } catch {
      // Fall through to the socket attempt.
    }
  }
  try {
    const { request } = await import('node:http');
    return await new Promise((resolve) => {
      const req = request(
        { socketPath: '/run/supervisor/api/supervisor.sock', path, method: 'GET', timeout: 3000 },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data);
              resolve(parsed?.data && typeof parsed.data === 'object' ? parsed.data : null);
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

/**
 * The Home Assistant Cloud (Nabu Casa) remote UI address, asked from Home
 * Assistant itself (websocket command cloud/status through the Supervisor
 * proxy; needs homeassistant_api). Null when Cloud is not signed in or
 * remote access is off. Nothing is logged: the address is the user's.
 */
async function cloudRemoteOrigin() {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token || typeof WebSocket !== 'function') return null;
  return await new Promise((resolve) => {
    let ws;
    const finish = (value) => {
      clearTimeout(timer);
      try { ws?.close(); } catch { /* already closed */ }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 5000);
    try {
      ws = new WebSocket('ws://supervisor/core/websocket');
    } catch {
      finish(null);
      return;
    }
    ws.onerror = () => finish(null);
    ws.onclose = () => finish(null);
    ws.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(String(event.data)); } catch { finish(null); return; }
      if (msg.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
      else if (msg.type === 'auth_ok') ws.send(JSON.stringify({ id: 1, type: 'cloud/status' }));
      else if (msg.type === 'auth_invalid') finish(null);
      else if (msg.type === 'result' && msg.id === 1) {
        const r = msg.success ? msg.result : null;
        const domain = typeof r?.remote_domain === 'string' ? r.remote_domain.trim() : '';
        const on = r?.logged_in === true && r?.remote_enabled !== false;
        finish(on && /^[a-z0-9.-]+\.ui\.nabu\.casa$/i.test(domain) ? `https://${domain}` : null);
      }
    };
  });
}

/** The host's primary IPv4 address on the home network, from Supervisor. */
function primaryIpv4(network) {
  const interfaces = Array.isArray(network?.interfaces) ? network.interfaces : [];
  const ordered = [...interfaces.filter((i) => i?.primary), ...interfaces.filter((i) => !i?.primary)];
  for (const iface of ordered) {
    const addresses = Array.isArray(iface?.ipv4?.address) ? iface.ipv4.address : [];
    for (const cidr of addresses) {
      const ip = typeof cidr === 'string' ? cidr.split('/')[0] : '';
      if (/^\d+\.\d+\.\d+\.\d+$/.test(ip) && !ip.startsWith('127.') && !ip.startsWith('172.30.')) return ip;
    }
  }
  return null;
}

/** Host port Home Assistant maps to the add-on's container port, or the container port. */
function hostPort(selfInfo, containerPort) {
  const mapped = selfInfo?.network?.[`${containerPort}/tcp`];
  return Number.isInteger(mapped) && mapped > 0 ? mapped : containerPort;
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
  setFromOption('AIOSTREAMS_URL', options.aiostreams_url);
  setFromOption('DEEPSEEK_API_KEY', options.deepseek_api_key);
  setFromOption('TRANSLATION_PROVIDERS', options.translation_providers);
  setFromOption('PUBLIC_BASE_URL', options.public_base_url);
  setFromOption('NEMESIS_CAST_DEVICES', options.cast_devices);

  // Ask Supervisor about this add-on and the host, so a fresh install needs
  // no hand-entered addresses. Nothing here is logged: the ingress path is a
  // capability secret and the addresses are the user's.
  const selfInfo = await supervisorGet('/addons/self/info');
  const slug = typeof selfInfo?.slug === 'string' ? selfInfo.slug : null;
  const ingressPathRaw = selfInfo?.ingress_url || selfInfo?.ingress_entry;
  const ingressPath = typeof ingressPathRaw === 'string' && ingressPathRaw.startsWith('/') ? ingressPathRaw.replace(/\/+$/, '') : null;
  // Nabu Casa: the option when set, otherwise found automatically from Home Assistant Cloud.
  let nabuOrigin = typeof options.nabu_casa_url === 'string' && options.nabu_casa_url.trim() !== ''
    ? options.nabu_casa_url.trim().replace(/\/+$/, '')
    : null;
  if (!nabuOrigin) {
    nabuOrigin = await cloudRemoteOrigin().catch(() => null);
    if (nabuOrigin) console.log('[nemesis-addon] Found the Home Assistant Cloud (Nabu Casa) remote address automatically');
  }

  // Nabu Casa HTTPS: when no explicit public_base_url is set, derive it as
  // <nabu_casa_url origin> + <this add-on's Supervisor ingress path>.
  if (!process.env.PUBLIC_BASE_URL && nabuOrigin) {
    if (ingressPath) {
      process.env.PUBLIC_BASE_URL = nabuOrigin + ingressPath;
      console.log('[nemesis-addon] PUBLIC_BASE_URL derived from Nabu Casa origin + Supervisor ingress path');
    } else {
      process.env.PUBLIC_BASE_URL = nabuOrigin;
      console.warn('[nemesis-addon] WARNING: could not read Supervisor ingress path; PUBLIC_BASE_URL set to the Nabu Casa origin only');
    }
  }

  // Home network address of the host (needs hassio_api for /network/info).
  const [network, core] = await Promise.all([supervisorGet('/network/info'), supervisorGet('/core/info')]);
  const lanIp = primaryIpv4(network);
  if (lanIp) {
    setIfUnset('NEMESIS_LAN_IP', lanIp);
    setIfUnset('NEMESIS_LAN_URL', `http://${lanIp}:${hostPort(selfInfo, 8787)}`);
  }
  if (!process.env.PUBLIC_BASE_URL && lanIp) {
    process.env.PUBLIC_BASE_URL = `http://${lanIp}:${hostPort(selfInfo, 8787)}`;
    console.log('[nemesis-addon] PUBLIC_BASE_URL set to the home network address of this Home Assistant host');
  }

  // Pairing links (the QR code a TV shows) open this add-on's panel in Home
  // Assistant: it signs the phone in as the Home Assistant user and the
  // console lists the waiting device. A raw /device page on the add-on port
  // has no browser sign-in of its own. Order: pairing_url option, Nabu Casa
  // (works from anywhere), then Home Assistant on the home network.
  const pairingOption = typeof options.pairing_url === 'string' ? options.pairing_url.trim().replace(/\/+$/, '') : '';
  if (pairingOption) {
    setIfUnset('PAIRING_URL', pairingOption);
  } else if (slug && !process.env.PAIRING_URL) {
    if (nabuOrigin) {
      process.env.PAIRING_URL = `${nabuOrigin}/${slug}`;
      console.log('[nemesis-addon] Pairing links open the Home Assistant panel of this add-on (Nabu Casa)');
    } else if (lanIp) {
      const port = Number.isInteger(core?.port) && core.port > 0 ? core.port : 8123;
      const scheme = core?.ssl === true ? 'https' : 'http';
      process.env.PAIRING_URL = `${scheme}://${lanIp}:${port}/${slug}`;
      console.log('[nemesis-addon] Pairing links open the Home Assistant panel of this add-on (home network)');
    }
  }
  if (!process.env.PAIRING_URL) {
    console.warn('[nemesis-addon] Could not work out a Home Assistant panel link for pairing; set pairing_url in the options');
  }

  // DATA_ENCRYPTION_KEY: encrypts secrets stored in the database. Kept apart
  // from token_secret so rotating the token secret never locks the data.
  // Persisted next to the database, so a normal Home Assistant backup has both.
  if (!process.env.DATA_ENCRYPTION_KEY) {
    let dataKey = '';
    try {
      dataKey = readFileSync('/data/data_key', 'utf8').trim();
    } catch {
      dataKey = '';
    }
    if (!dataKey) {
      dataKey = randomBytes(32).toString('base64url');
      writeFileSync('/data/data_key', dataKey, { mode: 0o600 });
      console.log('[nemesis-addon] Generated a data encryption key and persisted it to /data/data_key');
    }
    process.env.DATA_ENCRYPTION_KEY = dataKey;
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

  if (options.home_assistant_integration !== false && existsSync('/homeassistant')) {
    process.env.NEMESIS_HA_SOCKET = '/homeassistant/.nemesis-control.sock';
  }
  await import('./dist/entries/node.js');
  // Media players in Home Assistant: the AtlasMedia Player integration, kept in step with this add-on.
  void import('./integration.mjs').then(({ startIntegration }) => startIntegration(options))
    .catch(() => console.warn('[nemesis-addon] Could not install the AtlasMedia integration'));
} catch (error) {
  console.error('Failed to start nemesis-server (add-on entry):', error);
  process.exitCode = 1;
}
