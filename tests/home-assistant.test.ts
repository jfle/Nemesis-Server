import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';
import { registerHomeAssistantRoutes } from '../src/homeassistant/routes.js';
// @ts-expect-error plain ES module of the Home Assistant add-on
import { shareBroker } from '../addons/nemesis/discovery.mjs';
// @ts-expect-error plain ES module of the Home Assistant add-on
import { installIntegration, digest } from '../addons/nemesis/integration.mjs';

test('paired players get the MQTT login; others and the remote-access app do not', async () => {
  const ctx = await createTestContext();
  registerHomeAssistantRoutes(ctx.app);
  const remote = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    delete process.env.NEMESIS_MQTT_BROKER;
    assert.equal((await jsonRequest(ctx.app, '/api/home-assistant/mqtt', { headers: account.headers })).status, 404);
    shareBroker({ host: 'core-mosquitto', port: 1883, ssl: false, username: 'addons', password: 'secret' }, '192.168.1.128');
    assert.equal(process.env.NEMESIS_MQTT_BROKER, 'tcp://192.168.1.128:1883');
    assert.equal((await jsonRequest(ctx.app, '/api/home-assistant/mqtt')).status, 401);
    const ok = await jsonRequest(ctx.app, '/api/home-assistant/mqtt', { headers: account.headers });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { broker: 'tcp://192.168.1.128:1883', username: 'addons', password: 'secret' });
    // The remote-access listener never registers the route.
    const other = await seedAccount(remote.services, remote.config);
    assert.equal((await jsonRequest(remote.app, '/api/home-assistant/mqtt', { headers: other.headers })).status, 404);
  } finally {
    delete process.env.NEMESIS_MQTT_BROKER;
    delete process.env.NEMESIS_MQTT_USERNAME;
    delete process.env.NEMESIS_MQTT_PASSWORD;
    await ctx.close();
    await remote.close();
  }
});

test('a broker with a home network address is shared as is; none without an address', () => {
  const env: Record<string, string> = {};
  shareBroker({ host: '192.168.1.50', port: 8883, ssl: true, username: 'u', password: 'p' }, '192.168.1.128', env);
  assert.equal(env.NEMESIS_MQTT_BROKER, 'ssl://192.168.1.50:8883');
  shareBroker({ host: 'core-mosquitto', port: 1883 }, null, env);
  assert.equal(env.NEMESIS_MQTT_BROKER, undefined);
});

test('the integration is copied into custom_components, and an older copy is kept', () => {
  const root = mkdtempSync(join(tmpdir(), 'nemesis-ha-'));
  const configDir = join(root, 'homeassistant');
  const backupDir = join(root, 'backups');
  assert.equal(installIntegration({ configDir, backupDir }), 'installed');
  const target = join(configDir, 'custom_components', 'nemesis_player');
  assert.equal(JSON.parse(readFileSync(join(target, 'manifest.json'), 'utf8')).domain, 'nemesis_player');
  // Home Assistant's byte-code cache does not count as a change.
  mkdirSync(join(target, '__pycache__'));
  writeFileSync(join(target, '__pycache__', 'x.pyc'), 'x');
  assert.equal(installIntegration({ configDir, backupDir }), 'current');
  writeFileSync(join(target, 'media_player.py'), '# hand-made');
  assert.equal(installIntegration({ configDir, backupDir }), 'updated');
  assert.notEqual(readFileSync(join(target, 'media_player.py'), 'utf8'), '# hand-made');
  const [backup] = readdirSync(backupDir);
  assert.equal(readFileSync(join(backupDir, backup, 'media_player.py'), 'utf8'), '# hand-made');
  assert.ok(existsSync(join(target, 'translations', 'en.json')));
  assert.equal(digest(join(root, 'missing')), null);
});
