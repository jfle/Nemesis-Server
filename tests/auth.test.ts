import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';


test('a retried refresh gets the same unused successor, and reuse after rotation revokes the session', async () => {
  const ctx = await createTestContext();
  try {
    const app = ctx.app;
    const login = await jsonRequest(app, '/api/dev/login', {
      method: 'POST',
      body: { sub: 'refresh-user' },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));

    const first = await jsonRequest(app, '/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: login.body.refreshToken },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.notEqual(first.body.refreshToken, login.body.refreshToken);

    // A lost response / transport retry replays the previous token while its
    // successor is unused: return that same successor and keep the session.
    const retried = await jsonRequest(app, '/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: login.body.refreshToken },
    });
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal(retried.body.refreshToken, first.body.refreshToken);
    const stillPaired = await jsonRequest(app, '/api/auth/me', {
      headers: { authorization: `Bearer ${retried.body.accessToken}` },
    });
    assert.equal(stillPaired.status, 200);

    const second = await jsonRequest(app, '/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: first.body.refreshToken },
    });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.notEqual(second.body.refreshToken, first.body.refreshToken);

    // Now the successor HAS been used, so replaying the old token is theft.
    const reused = await jsonRequest(app, '/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: login.body.refreshToken },
    });
    assert.equal(reused.status, 401);
    assert.equal(reused.body.error.details.code, 'invalid_grant');

    // Reuse detection revokes the whole session, including the fresh token.
    const afterRevoke = await jsonRequest(app, '/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: second.body.refreshToken },
    });
    assert.equal(afterRevoke.status, 401);

    const me = await jsonRequest(app, '/api/auth/me', {
      headers: { authorization: `Bearer ${second.body.accessToken}` },
    });
    assert.equal(me.status, 401);
    assert.equal(me.body.error.details.code, 'session_revoked');

    const stored = await ctx.db.queryOne<{ token_sealed: string }>(
      'SELECT token_sealed FROM refresh_tokens WHERE session_id = ? ORDER BY issued_at DESC LIMIT 1',
      [second.body.sessionId],
    );
    assert.match(stored?.token_sealed ?? '', /^enc:v1:/);
    assert.ok(!stored!.token_sealed.includes(second.body.refreshToken));
  } finally {
    await ctx.close();
  }
});

test('concurrent refresh requests with the same token all receive the same successor', async () => {
  const ctx = await createTestContext();
  try {
    const app = ctx.app;
    const login = await jsonRequest(app, '/api/dev/login', {
      method: 'POST',
      body: { sub: 'concurrent-refresh-user' },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));

    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        jsonRequest(app, '/api/auth/refresh', {
          method: 'POST',
          body: { refreshToken: login.body.refreshToken },
        }),
      ),
    );
    for (const result of results) {
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.refreshToken, results[0]!.body.refreshToken);
    }
    const rotated = await jsonRequest(app, '/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: results[0]!.body.refreshToken },
    });
    assert.equal(rotated.status, 200, JSON.stringify(rotated.body));
    assert.notEqual(rotated.body.refreshToken, results[0]!.body.refreshToken);
  } finally {
    await ctx.close();
  }
});

test('device pairing code flow issues tokens once', async () => {
  const ctx = await createTestContext();
  try {
    const app = (await import('../src/app.js')).buildApp({ db: ctx.db, config: ctx.config });
    const account = await seedAccount(ctx.services, ctx.config);

    const start = await jsonRequest(app, '/api/auth/device/start', {
      method: 'POST',
      body: { deviceName: 'Living room TV', platform: 'androidtv' },
    });
    assert.equal(start.status, 201);
    assert.match(start.body.userCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const pending = await jsonRequest(app, '/api/auth/device/token', {
      method: 'POST',
      body: { deviceCode: start.body.deviceCode },
    });
    assert.equal(pending.status, 202);
    assert.equal(pending.body.status, 'pending');

    const approve = await jsonRequest(app, '/api/auth/device/approve', {
      method: 'POST',
      headers: account.headers,
      body: { userCode: start.body.userCode },
    });
    assert.equal(approve.status, 200, JSON.stringify(approve.body));

    const token = await jsonRequest(app, '/api/auth/device/token', {
      method: 'POST',
      body: { deviceCode: start.body.deviceCode },
    });
    assert.equal(token.status, 200, JSON.stringify(token.body));
    assert.equal(token.body.profile.id, account.profileId);
    assert.ok(token.body.accessToken);

    const second = await jsonRequest(app, '/api/auth/device/token', {
      method: 'POST',
      body: { deviceCode: start.body.deviceCode },
    });
    assert.equal(second.status, 409);
  } finally {
    await ctx.close();
  }
});

test('logout revokes the access token immediately', async () => {
  const ctx = await createTestContext();
  try {
    const app = (await import('../src/app.js')).buildApp({ db: ctx.db, config: ctx.config });
    const account = await seedAccount(ctx.services, ctx.config);

    const before = await jsonRequest(app, '/api/auth/me', { headers: account.headers });
    assert.equal(before.status, 200);

    const logout = await jsonRequest(app, '/api/auth/logout', { method: 'POST', headers: account.headers });
    assert.equal(logout.status, 204);

    const after = await jsonRequest(app, '/api/auth/me', { headers: account.headers });
    assert.equal(after.status, 401);
  } finally {
    await ctx.close();
  }
});

test('profile invites let a second account join', async () => {
  const ctx = await createTestContext();
  try {
    const app = (await import('../src/app.js')).buildApp({ db: ctx.db, config: ctx.config });
    const owner = await seedAccount(ctx.services, ctx.config, { subject: 'owner-sub' });
    const guest = await seedAccount(ctx.services, ctx.config, { subject: 'guest-sub', name: 'Guest' });

    const invite = await jsonRequest(app, `/api/profiles/${owner.profileId}/invites`, {
      method: 'POST',
      headers: owner.headers,
      body: { role: 'member', expiresInDays: 7, maxUses: 1 },
    });
    assert.equal(invite.status, 201, JSON.stringify(invite.body));
    assert.match(invite.body.code, /^nmi_/);

    const join = await jsonRequest(app, '/api/profiles/join', {
      method: 'POST',
      headers: guest.headers,
      body: { code: invite.body.code },
    });
    assert.equal(join.status, 201, JSON.stringify(join.body));
    assert.equal(join.body.profile.id, owner.profileId);

    const profiles = await jsonRequest(app, '/api/profiles', { headers: guest.headers });
    assert.equal(profiles.status, 200);
    assert.ok(profiles.body.profiles.some((profile: { id: string }) => profile.id === owner.profileId));

    const secondJoin = await jsonRequest(app, '/api/profiles/join', {
      method: 'POST',
      headers: guest.headers,
      body: { code: invite.body.code },
    });
    assert.equal(secondJoin.status, 410);
  } finally {
    await ctx.close();
  }
});
