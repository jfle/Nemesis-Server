import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';

test('the device approval page is served at /device', async () => {
  const ctx = await createTestContext();
  try {
    const response = await ctx.app.request('/device?code=ABCD-1234');
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    assert.match(body, /Approve device pairing/);
    assert.match(body, /data-dev-login="1"/);
    assert.ok(!body.includes(ctx.config.tokenSecret));
  } finally {
    await ctx.close();
  }
});

test('the device page hides dev login without insecure config, regardless of the console', async () => {
  const ctx = await createTestContext({ config: { allowInsecureConfig: false, consoleEnabled: false } });
  try {
    const response = await ctx.app.request('/device');
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(body, /data-dev-login="0"/);
    assert.match(body, /Paste a token/);

    // The console itself is off, but pairing must still be approvable.
    const root = await ctx.app.request('/');
    assert.match(root.headers.get('content-type') ?? '', /application\/json/);
  } finally {
    await ctx.close();
  }
});

test('the device page client script parses', async () => {
  const ctx = await createTestContext();
  try {
    const html = await (await ctx.app.request('/device')).text();
    const match = html.match(/<script>([\s\S]*)<\/script>/);
    assert.ok(match, 'the page must contain one inline script');
    assert.doesNotThrow(() => new Function(match![1]));
  } finally {
    await ctx.close();
  }
});

test('a configured pairing URL replaces the /device link, and waiting devices are listed for approval', async () => {
  const pairingUrl = 'https://ha.test/hassio/ingress/local_nemesis';
  const ctx = await createTestContext({ config: { pairingUrl } });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const start = await jsonRequest(ctx.app, '/api/auth/device/start', {
      method: 'POST',
      body: { deviceName: 'Living room TV', platform: 'androidtv' },
    });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    assert.equal(start.body.verificationUri, pairingUrl);
    assert.equal(start.body.verificationUriComplete, pairingUrl);

    const anonymous = await jsonRequest(ctx.app, '/api/auth/device/pending');
    assert.equal(anonymous.status, 401);

    const listed = await jsonRequest(ctx.app, '/api/auth/device/pending', { headers: account.headers });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.equal(listed.body.devices.length, 1);
    assert.equal(listed.body.devices[0].userCode, start.body.userCode);
    assert.equal(listed.body.devices[0].deviceName, 'Living room TV');
    assert.equal(listed.body.devices[0].platform, 'androidtv');
    assert.equal(listed.body.devices[0].deviceCode, undefined);

    const approved = await jsonRequest(ctx.app, '/api/auth/device/approve', {
      method: 'POST',
      headers: account.headers,
      body: { userCode: listed.body.devices[0].userCode },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));

    const after = await jsonRequest(ctx.app, '/api/auth/device/pending', { headers: account.headers });
    assert.equal(after.body.devices.length, 0);
  } finally {
    await ctx.close();
  }
});

test('device pairing completes end to end through approve and poll', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);

    const start = await jsonRequest(ctx.app, '/api/auth/device/start', {
      method: 'POST',
      body: { deviceName: 'Living room TV', platform: 'androidtv' },
    });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    assert.match(start.body.userCode, /^\w{4}-\w{4}$/);
    assert.equal(start.body.verificationUri, 'https://nemesis.test/device');
    assert.ok(start.body.verificationUriComplete.includes(`/device?code=${encodeURIComponent(start.body.userCode)}`));

    const pending = await jsonRequest(ctx.app, '/api/auth/device/token', {
      method: 'POST',
      body: { deviceCode: start.body.deviceCode },
    });
    assert.equal(pending.status, 202);
    assert.equal(pending.body.status, 'pending');

    const wrongCode = await jsonRequest(ctx.app, '/api/auth/device/approve', {
      method: 'POST',
      headers: account.headers,
      body: { userCode: 'ZZZZ-9999' },
    });
    assert.equal(wrongCode.status, 404);

    const approved = await jsonRequest(ctx.app, '/api/auth/device/approve', {
      method: 'POST',
      headers: account.headers,
      body: { userCode: start.body.userCode },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.profileId, account.profileId);

    const reapprove = await jsonRequest(ctx.app, '/api/auth/device/approve', {
      method: 'POST',
      headers: account.headers,
      body: { userCode: start.body.userCode },
    });
    assert.equal(reapprove.status, 409);

    const granted = await jsonRequest(ctx.app, '/api/auth/device/token', {
      method: 'POST',
      body: { deviceCode: start.body.deviceCode },
    });
    assert.equal(granted.status, 200, JSON.stringify(granted.body));
    assert.equal(granted.body.profile.id, account.profileId);

    const me = await jsonRequest(ctx.app, '/api/auth/me', {
      headers: { authorization: `Bearer ${granted.body.accessToken}` },
    });
    assert.equal(me.status, 200);
    assert.equal(me.body.profile.id, account.profileId);

    // Device-paired sessions get the long refresh lifetime, and rotation
    // keeps it (instead of shortening back to the 30-day default).
    assert.equal(granted.body.refreshExpiresIn, 180 * 24 * 60 * 60);
    const refreshed = await ctx.services.auth.refresh(granted.body.refreshToken);
    assert.equal(refreshed.refreshExpiresIn, 180 * 24 * 60 * 60);
    const sessionRow = await ctx.db.queryOne<{ refresh_ttl_days: number }>(
      'SELECT refresh_ttl_days FROM sessions WHERE id = ?',
      [granted.body.sessionId],
    );
    assert.equal(sessionRow?.refresh_ttl_days, 180);

    const replay = await jsonRequest(ctx.app, '/api/auth/device/token', {
      method: 'POST',
      body: { deviceCode: start.body.deviceCode },
    });
    assert.equal(replay.status, 409);
  } finally {
    await ctx.close();
  }
});

test('the device page renders no Google sign-in wiring', async () => {
  const ctx = await createTestContext();
  try {
    const body = await (await ctx.app.request('/device')).text();
    assert.ok(!body.includes('accounts.google.com/gsi/client'));
    assert.ok(!body.includes('data-google-client-id'));
    assert.ok(!body.includes('/auth/google'));
  } finally {
    await ctx.close();
  }
});
