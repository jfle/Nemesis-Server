import test from 'node:test';
import assert from 'node:assert/strict';
import { userFromIngressHeaders, SUPERVISOR_INGRESS_IP } from '../src/http/ingress.js';
import { createTestContext, jsonRequest } from './helpers.js';

const HA_USER = { id: 'ha-user-1', username: 'alex', displayName: 'Alex Home' };

function headers(values: Record<string, string | undefined>): (name: string) => string | undefined {
  return (name) => values[name.toLowerCase()];
}

test('ingress identity is only trusted from the Supervisor proxy address', () => {
  const good = headers({
    'x-remote-user-id': ' ha-user-1 ',
    'x-remote-user-name': 'alex',
    'x-remote-user-display-name': 'Alex Home',
  });
  assert.deepEqual(userFromIngressHeaders(good, SUPERVISOR_INGRESS_IP), {
    id: 'ha-user-1',
    username: 'alex',
    displayName: 'Alex Home',
  });
  // IPv4-mapped IPv6 loopback form of the same proxy address.
  assert.equal(userFromIngressHeaders(good, `::ffff:${SUPERVISOR_INGRESS_IP}`)?.id, 'ha-user-1');
  // Direct-port callers and unknown sources are never trusted, however
  // convincing their forged headers look.
  assert.equal(userFromIngressHeaders(good, '192.168.1.50'), null);
  assert.equal(userFromIngressHeaders(good, null), null);
  assert.equal(userFromIngressHeaders(good, undefined), null);
  // No user id header -> unknown user, explicitly not a default account.
  assert.equal(userFromIngressHeaders(headers({}), SUPERVISOR_INGRESS_IP), null);
  assert.equal(userFromIngressHeaders(headers({ 'x-remote-user-id': '  ' }), SUPERVISOR_INGRESS_IP), null);
  // Optional headers degrade to nulls, not strings like "undefined".
  assert.deepEqual(userFromIngressHeaders(headers({ 'x-remote-user-id': 'u9' }), SUPERVISOR_INGRESS_IP), {
    id: 'u9',
    username: null,
    displayName: null,
  });
});

test('ingress bootstrap mints a session for the HA user and reuses their account', async () => {
  const ctx = await createTestContext({ ingressUser: HA_USER });
  try {
    const headersIn = { 'x-nemesis-ingress': '1', 'sec-fetch-site': 'same-origin' };
    const first = await jsonRequest(ctx.app, '/api/auth/ingress', { method: 'POST', headers: headersIn });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.profile.name, 'Alex Home');
    assert.equal(first.body.profiles.length, 1);

    const me = await jsonRequest(ctx.app, '/api/auth/me', {
      headers: { authorization: `Bearer ${first.body.accessToken}` },
    });
    assert.equal(me.status, 200);
    assert.equal(me.body.profile.id, first.body.profile.id);

    const second = await jsonRequest(ctx.app, '/api/auth/ingress', { method: 'POST', headers: headersIn });
    assert.equal(second.status, 200);
    assert.equal(second.body.profile.id, first.body.profile.id, 'same HA user reuses the same profile');
    assert.equal(second.body.profiles.length, 1);
  } finally {
    await ctx.close();
  }
});

test('ingress bootstrap requires the custom header and a non-cross-site fetch', async () => {
  const ctx = await createTestContext({ ingressUser: HA_USER });
  try {
    const noHeader = await jsonRequest(ctx.app, '/api/auth/ingress', { method: 'POST' });
    assert.equal(noHeader.status, 403);

    const crossSite = await jsonRequest(ctx.app, '/api/auth/ingress', {
      method: 'POST',
      headers: { 'x-nemesis-ingress': '1', 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(crossSite.status, 403);
  } finally {
    await ctx.close();
  }
});

test('ingress bootstrap is unavailable without a trusted ingress resolver', async () => {
  const ctx = await createTestContext();
  try {
    const response = await jsonRequest(ctx.app, '/api/auth/ingress', {
      method: 'POST',
      headers: { 'x-nemesis-ingress': '1', 'x-remote-user-id': 'spoofed', 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(response.status, 403);
  } finally {
    await ctx.close();
  }
});

test('console and device pages wire the ingress bootstrap', async () => {
  const ctx = await createTestContext();
  try {
    for (const path of ['/', '/device']) {
      const body = await (await ctx.app.request(path)).text();
      assert.ok(body.includes('/auth/ingress'), `${path} should call the ingress bootstrap`);
      assert.ok(body.includes('X-Nemesis-Ingress'), `${path} should send the ingress header`);
    }
  } finally {
    await ctx.close();
  }
});

test('the first Home Assistant user claims profiles made by the local account before HA sign-in', async () => {
  const ctx = await createTestContext({ ingressUser: HA_USER });
  try {
    // A Stremio import run from the console before HA sign-in existed lands in local-user's profile.
    const legacy = await ctx.services.auth.loginAsDev({ sub: 'local-user', name: 'My Profile' });
    const legacyId = legacy.profile.id;

    // This HA user already signed in once and got an empty profile of their own.
    await ctx.services.auth.loginAsDev({ sub: `ha:${HA_USER.id}`, name: 'Alex Home' });

    const headersIn = { 'x-nemesis-ingress': '1', 'sec-fetch-site': 'same-origin' };
    const first = await jsonRequest(ctx.app, '/api/auth/ingress', { method: 'POST', headers: headersIn });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.profile.id, legacyId, 'the claimed profile is selected');
    assert.equal(first.body.profiles.length, 2);

    const again = await jsonRequest(ctx.app, '/api/auth/ingress', { method: 'POST', headers: headersIn });
    assert.equal(again.body.profile.id, legacyId, 'and stays selected on later sign-ins');

    // The local account keeps its membership; a second HA user does not get the claimed profile.
    assert.equal((await ctx.services.auth.listProfiles('local-user')).length, 1);
    const other = await ctx.services.auth.loginWithHomeAssistant({ haUserId: 'ha-user-2', displayName: 'Sam' });
    assert.notEqual(other.profile.id, legacyId);
    assert.equal(other.profiles.length, 1);
  } finally {
    await ctx.close();
  }
});
