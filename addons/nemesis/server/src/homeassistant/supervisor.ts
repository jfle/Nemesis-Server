// Calls from the Home Assistant add-on to Supervisor, and through it to Home Assistant.
// Supervisor 2026.11.1 and newer give each add-on its own Unix socket, which identifies
// the add-on without a token. Older versions only offer the network address and a token.
import { request } from 'node:http';
import { connect } from 'node:net';
import { WebSocket } from 'ws';

type Route = { socketPath: string } | { hostname: string; token: string };

/** How to reach Supervisor, or null outside the add-on. */
export function supervisorRoute(env: NodeJS.ProcessEnv = process.env): Route | null {
  if (env.SUPERVISOR_SOCKET) return { socketPath: env.SUPERVISOR_SOCKET };
  if (env.SUPERVISOR_TOKEN) return { hostname: 'supervisor', token: env.SUPERVISOR_TOKEN };
  return null;
}

/** The parsed JSON reply to a request. Throws when Supervisor is missing, slow or refuses. */
export async function supervisorRequest(path: string, body?: unknown, timeoutMs = 3000): Promise<unknown> {
  const route = supervisorRoute();
  if (!route) throw Error('Supervisor is not available');
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const headers: Record<string, string | number> = {};
  if ('token' in route) headers.Authorization = `Bearer ${route.token}`;
  else headers.Host = 'localhost';
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }
  const target = 'token' in route ? { hostname: route.hostname } : { socketPath: route.socketPath };
  return await new Promise((resolve, reject) => {
    const req = request({ ...target, path, headers, method: payload === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(timeoutMs) }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { data += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status > 299) { reject(Error(`Supervisor answered ${status}`)); return; }
        try { resolve(JSON.parse(data)); } catch { reject(Error('Supervisor sent an invalid reply')); }
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

/** The `data` object of a Supervisor GET, or null. */
export async function supervisorGet(path: string): Promise<Record<string, unknown> | null> {
  try {
    const reply = await supervisorRequest(path) as { data?: unknown } | null;
    return reply?.data && typeof reply.data === 'object' ? reply.data as Record<string, unknown> : null;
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
export async function cloudRemoteOrigin(timeoutMs = 5000): Promise<string | null> {
  const route = supervisorRoute();
  if (!route) return null;
  return await new Promise((resolve) => {
    const ws = 'token' in route
      ? new WebSocket(`ws://${route.hostname}/core/websocket`)
      : new WebSocket('ws://localhost/core/websocket', { createConnection: () => connect(route.socketPath) });
    const finish = (value: string | null) => {
      clearTimeout(timer);
      resolve(value);
      ws.close();
    };
    const timer = setTimeout(() => { finish(null); ws.terminate(); }, timeoutMs);
    ws.on('error', () => finish(null));
    ws.on('close', () => finish(null));
    ws.on('message', (raw) => {
      let msg: any;
      try { msg = JSON.parse(String(raw)); } catch { finish(null); return; }
      // Supervisor waits for an auth message on the socket too, but ignores the token there.
      if (msg?.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: 'token' in route ? route.token : '' }));
      else if (msg?.type === 'auth_ok') ws.send(JSON.stringify({ id: 1, type: 'cloud/status' }));
      else if (msg?.type === 'auth_invalid') finish(null);
      else if (msg?.type === 'result' && msg.id === 1) {
        const r = msg.success ? msg.result : null;
        const domain = typeof r?.remote_domain === 'string' ? r.remote_domain.trim() : '';
        const on = r?.logged_in === true && r?.remote_enabled !== false;
        finish(on && /^[a-z0-9.-]+\.ui\.nabu\.casa$/i.test(domain) ? `https://${domain}` : null);
      }
    });
  });
}
