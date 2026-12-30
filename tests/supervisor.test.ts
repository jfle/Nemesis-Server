import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { readSensors } from '../src/homeassistant/sensors.js';
import { cloudRemoteOrigin, supervisorGet, supervisorRequest, supervisorRoute } from '../src/homeassistant/supervisor.js';

test('the add-on calls Supervisor over its socket, and by token only without one', async (t) => {
  assert.deepEqual(supervisorRoute({ SUPERVISOR_SOCKET: '/s', SUPERVISOR_TOKEN: 'x' }), { socketPath: '/s' });
  assert.deepEqual(supervisorRoute({ SUPERVISOR_TOKEN: 'x' }), { hostname: 'supervisor', token: 'x' });
  assert.equal(supervisorRoute({}), null);

  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\nemesis-supervisor-' + process.pid : join(tmpdir(), 'nemesis-supervisor-' + process.pid + '.sock');
  const seen: { path: string; method: string; body: string; authorization?: string }[] = [];
  let cloud: Record<string, unknown> = { logged_in: true, remote_enabled: true, remote_domain: 'abc.ui.nabu.casa' };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ path: req.url!, method: req.method!, body, authorization: req.headers.authorization });
      if (req.url === '/slow') return;
      if (req.url === '/refused') res.statusCode = 403;
      res.end(req.url === '/core/api/template'
        ? JSON.stringify([['nemesis_0123456789abcdef', 'sensor.lounge_position', 'Position', '0', 's']])
        : JSON.stringify({ result: 'ok', data: { slug: 'local_nemesis' } }));
    });
  });
  const sockets = new WebSocketServer({ server, path: '/core/websocket' });
  sockets.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'auth_required' }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      ws.send(JSON.stringify(msg.type === 'auth' ? { type: 'auth_ok' } : { id: msg.id, type: 'result', success: true, result: cloud }));
    });
  });
  await new Promise<void>((resolve) => server.listen(endpoint, resolve));
  const before = { ...process.env };
  t.after(() => {
    for (const name of ['SUPERVISOR_SOCKET', 'SUPERVISOR_TOKEN', 'NEMESIS_HA_SOCKET']) {
      if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    }
    for (const ws of sockets.clients) ws.terminate();
    server.closeAllConnections();
    server.close();
  });
  process.env.SUPERVISOR_SOCKET = endpoint;
  process.env.NEMESIS_HA_SOCKET = 'on';
  delete process.env.SUPERVISOR_TOKEN;

  assert.deepEqual(await supervisorGet('/addons/self/info'), { slug: 'local_nemesis' });
  assert.equal(await supervisorGet('/refused'), null);
  await assert.rejects(supervisorRequest('/slow', undefined, 100));
  assert.equal((await readSensors()).get('nemesis_0123456789abcdef')?.[0]?.value, '0');
  const template = seen.find((r) => r.path === '/core/api/template')!;
  assert.equal(template.method, 'POST');
  assert.ok(JSON.parse(template.body).template.includes('nemesis_player'));
  assert.ok(seen.every((r) => r.authorization === undefined));

  assert.equal(await cloudRemoteOrigin(), 'https://abc.ui.nabu.casa');
  cloud = { logged_in: true, remote_enabled: false, remote_domain: 'abc.ui.nabu.casa' };
  assert.equal(await cloudRemoteOrigin(), null);
  process.env.SUPERVISOR_SOCKET = endpoint + '-missing';
  assert.equal(await cloudRemoteOrigin(), null);
  assert.equal(await supervisorGet('/addons/self/info'), null);
});
