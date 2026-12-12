import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRemoteBaseUrl, loadConfig, publicListenerConfig, remoteAccessInfo } from '../src/config.js';
import { describeCertificate } from '../src/entries/tls.js';
import { buildApp } from '../src/app.js';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';

// Self-signed test certificate (no key is kept anywhere).
const SELF_SIGNED = `-----BEGIN CERTIFICATE-----
MIIBgjCCASmgAwIBAgIUBGi8RTUizJY9ahniLrCHNCSziWkwCgYIKoZIzj0EAwIw
FzEVMBMGA1UEAwwMbmVtZXNpcy10ZXN0MB4XDTI2MTIxMjEwMjYwNVoXDTM2MTIw
OTEwMjYwNVowFzEVMBMGA1UEAwwMbmVtZXNpcy10ZXN0MFkwEwYHKoZIzj0CAQYI
KoZIzj0DAQcDQgAEQ/Mw/SfuePFIPK2SgRL/cmCNWeax5FiE8acrRNAJWo4YOVcj
5YcR0yxe22MNRq9ekNrTROY9FkGbHSaOY38UU6NTMFEwHQYDVR0OBBYEFGlw0Uhl
4JXdi8VZ+wJLO1ymIS0iMB8GA1UdIwQYMBaAFGlw0Uhl4JXdi8VZ+wJLO1ymIS0i
MA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDRwAwRAIgSQ5xJ81zf5sCxtZM
WGt7kDh9qI18x7SEmYeDV+3QlLsCIB3u8pN2aSO7HMKsP+6XMe+oC7+oIywisXje
/yzsrAF3
-----END CERTIFICATE-----
`;

test('remote base URL is built from a host name or IP and the external port', () => {
  assert.equal(buildRemoteBaseUrl('', 8788), null);
  assert.equal(buildRemoteBaseUrl(undefined, 8788), null);
  assert.equal(buildRemoteBaseUrl('Home.Example.DynDNS.org', 8788), 'https://home.example.dyndns.org:8788');
  assert.equal(buildRemoteBaseUrl('https://home.example.org/', 443), 'https://home.example.org');
  assert.equal(buildRemoteBaseUrl('203.0.113.7', 9443), 'https://203.0.113.7:9443');
  assert.equal(buildRemoteBaseUrl('2001:db8::7', 8788), 'https://[2001:db8::7]:8788');
  assert.throws(() => buildRemoteBaseUrl('evil.example/path', 8788));
  assert.throws(() => buildRemoteBaseUrl('user@evil.example', 8788));
  assert.throws(() => buildRemoteBaseUrl('home.example.org', 70000));

  const config = loadConfig({
    NEMESIS_ALLOW_INSECURE_CONFIG: '1',
    PUBLIC_HOST: 'home.example.org',
    PUBLIC_PORT: '8443',
  });
  assert.equal(config.remoteBaseUrl, 'https://home.example.org:8443');
  assert.equal(loadConfig({ NEMESIS_ALLOW_INSECURE_CONFIG: '1' }).remoteBaseUrl, null);
});

test('a self-signed certificate is described for pinning', () => {
  const info = describeCertificate(SELF_SIGNED);
  assert.equal(info.trust, 'pinned');
  assert.match(info.certSha256, /^[0-9a-f]{64}$/);
  assert.match(info.spkiSha256, /^[A-Za-z0-9+/]{43}=$/);
  assert.ok(Date.parse(info.notAfter) > Date.now());
});

test('the public listener config cannot be loosened by the LAN options', () => {
  const ctxConfig = loadConfig({ NEMESIS_ALLOW_INSECURE_CONFIG: '1', RATE_LIMIT_DISABLED: '1', TRUST_PROXY: '1' });
  const hardened = publicListenerConfig(ctxConfig);
  assert.equal(hardened.allowInsecureConfig, false);
  assert.equal(hardened.consoleEnabled, false);
  assert.equal(hardened.rateLimitEnabled, true);
  assert.equal(hardened.trustProxy, false);
  assert.equal(hardened.publicListener, true);
  // The LAN config object is untouched.
  assert.equal(ctxConfig.allowInsecureConfig, true);
});

test('the public listener offers no dev login, console or ingress sign-in', async () => {
  const ctx = await createTestContext({ config: { allowInsecureConfig: true } });
  try {
    const app = buildApp({
      db: ctx.db,
      config: publicListenerConfig(ctx.config),
      ingressUserResolver: () => ({ id: 'ha-user', username: 'admin', displayName: 'Admin' }),
    });

    const dev = await jsonRequest(app, '/api/dev/login', { method: 'POST', body: { email: 'x@example.com' } });
    assert.equal(dev.status, 404);

    const ingress = await jsonRequest(app, '/api/auth/ingress', {
      method: 'POST',
      headers: { 'x-nemesis-ingress': '1' },
      body: {},
    });
    assert.equal(ingress.status, 404);

    const root = await app.request('/');
    assert.match(root.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(root.headers.get('strict-transport-security'), 'max-age=31536000');

    const device = await (await app.request('/device')).text();
    assert.match(device, /data-dev-login="0"/);

    // The LAN app built from the same options still has its dev login.
    const lan = await jsonRequest(ctx.app, '/api/dev/login', { method: 'POST', body: { email: 'x@example.com' } });
    assert.notEqual(lan.status, 404);
  } finally {
    await ctx.close();
  }
});

test('repeated failed sign-ins on the public listener are refused for a while', async () => {
  const ctx = await createTestContext();
  try {
    const app = buildApp({
      db: ctx.db,
      config: publicListenerConfig({ ...ctx.config, rateLimitPublicAuthFailuresPerMinute: 3 }),
    });
    const bogus = { authorization: 'Bearer not-a-token' };
    for (let i = 0; i < 3; i += 1) {
      const response = await jsonRequest(app, '/api/auth/me', { headers: bogus });
      assert.equal(response.status, 401);
    }
    const blocked = await jsonRequest(app, '/api/auth/me', { headers: bogus });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error.code, 'too_many_requests');
    // Even the health check is refused for that address until the window resets.
    assert.equal((await app.request('/health')).status, 429);
  } finally {
    await ctx.close();
  }
});

test('the public listener caps requests per client address', async () => {
  const ctx = await createTestContext();
  try {
    const app = buildApp({ db: ctx.db, config: publicListenerConfig({ ...ctx.config, rateLimitPublicPerMinute: 2 }) });
    assert.equal((await app.request('/health')).status, 200);
    assert.equal((await app.request('/health')).status, 200);
    const third = await app.request('/health');
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) >= 1);
  } finally {
    await ctx.close();
  }
});

test('paired players are handed the remote address and certificate pin', async () => {
  const remoteTls = describeCertificate(SELF_SIGNED);
  const ctx = await createTestContext({
    config: { remoteBaseUrl: 'https://home.example.org:8788', remoteTls },
  });
  try {
    const expected = {
      url: 'https://home.example.org:8788',
      trust: 'pinned',
      certSha256: remoteTls.certSha256,
      spkiSha256: remoteTls.spkiSha256,
      fingerprint: remoteTls.certSha256.toUpperCase().match(/../g)!.join(':'),
      notAfter: remoteTls.notAfter,
    };
    assert.deepEqual(remoteAccessInfo(ctx.config), expected);

    // Anonymous clients learn only that remote access is on, not where.
    const api = await jsonRequest(ctx.app, '/api');
    assert.equal(api.body.config.remoteAccess, 'pinned');
    assert.ok(!JSON.stringify(api.body).includes('home.example.org'));
    assert.equal((await jsonRequest(ctx.app, '/api/server/remote')).status, 401);

    const account = await seedAccount(ctx.services, ctx.config);
    const remote = await jsonRequest(ctx.app, '/api/server/remote', { headers: account.headers });
    assert.equal(remote.status, 200);
    assert.deepEqual(remote.body.remote, expected);

    // Device pairing hands the address over with the tokens.
    const start = await jsonRequest(ctx.app, '/api/auth/device/start', {
      method: 'POST',
      body: { deviceName: 'Living room TV', platform: 'androidtv' },
    });
    assert.equal(start.status, 201);
    // Without a Home Assistant panel link, pairing opens the remote HTTPS address.
    assert.equal(start.body.verificationUri, 'https://home.example.org:8788/device');
    const approved = await jsonRequest(ctx.app, '/api/auth/device/approve', {
      method: 'POST',
      headers: account.headers,
      body: { userCode: start.body.userCode },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const token = await jsonRequest(ctx.app, '/api/auth/device/token', {
      method: 'POST',
      body: { deviceCode: start.body.deviceCode },
    });
    assert.equal(token.status, 200, JSON.stringify(token.body));
    assert.ok(token.body.refreshToken);
    assert.deepEqual(token.body.remote, expected);

    // Players paired before remote access learn it on their next refresh.
    const refreshed = await jsonRequest(ctx.app, '/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: token.body.refreshToken },
    });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.deepEqual(refreshed.body.remote, expected);
  } finally {
    await ctx.close();
  }
});

test('a CA-issued certificate is not pinned', async () => {
  const ctx = await createTestContext({
    config: {
      remoteBaseUrl: 'https://home.example.org',
      remoteTls: { trust: 'public-ca', certSha256: 'a'.repeat(64), spkiSha256: 'b', notAfter: '2027-03-01T00:00:00.000Z' },
    },
  });
  try {
    const info = remoteAccessInfo(ctx.config);
    assert.equal(info?.trust, 'public-ca');
    assert.equal(info?.certSha256, null);
    assert.equal(info?.spkiSha256, null);
    assert.equal(info?.fingerprint, null);
  } finally {
    await ctx.close();
  }
});

test('a Home Assistant panel link stays the pairing link when remote access is on', async () => {
  const pairingUrl = 'http://192.0.2.10:8123/local_nemesis';
  const ctx = await createTestContext({
    config: { pairingUrl, remoteBaseUrl: 'https://home.example.org:8788' },
  });
  try {
    const start = await jsonRequest(ctx.app, '/api/auth/device/start', {
      method: 'POST',
      body: { deviceName: 'Living room TV', platform: 'androidtv' },
    });
    assert.equal(start.status, 201);
    // The remote /device page has no browser sign-in, so the phone must land on the HA panel.
    assert.equal(start.body.verificationUri, pairingUrl);
    assert.equal(start.body.verificationUriComplete, pairingUrl);
  } finally {
    await ctx.close();
  }
});
