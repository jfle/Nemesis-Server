import test from 'node:test';
import assert from 'node:assert/strict';
import { randomId } from '../src/util/ids.js';
import { signHs256 } from '../src/util/jwt.js';
import { addDays, nowIso } from '../src/util/time.js';
import { createTestContext, jsonRequest, seedAccount } from './helpers.js';
import type { TestContext } from './helpers.js';

/**
 * Mints a session and access token for a Google account on a profile it does
 * not own, which is what a joined account actually receives in production.
 */
async function sharedProfileSession(
  ctx: TestContext,
  input: { profileId: string; googleSub: string; email?: string },
): Promise<{ sessionId: string; headers: Record<string, string> }> {
  const email = input.email ?? 'guest@example.com';
  const sessionId = randomId('ses');
  const now = new Date();
  await ctx.db.execute(
    `INSERT INTO sessions (id, profile_id, google_sub, email, device_name, platform, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, 'test', 'test', ?, ?, ?)`,
    [sessionId, input.profileId, input.googleSub, email, nowIso(now), nowIso(now), addDays(nowIso(now), 30)],
  );

  const issuedAt = Math.floor(now.getTime() / 1000);
  const token = await signHs256(
    {
      iss: 'nemesis',
      typ: 'access',
      sub: input.googleSub,
      pid: input.profileId,
      sid: sessionId,
      jti: randomId('at'),
      email,
      iat: issuedAt,
      exp: issuedAt + ctx.config.accessTokenTtlSeconds,
    },
    ctx.config.tokenSecret,
  );
  return { sessionId, headers: { authorization: `Bearer ${token}` } };
}

test('profiles can be created, renamed and listed', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);

    const initial = await jsonRequest(ctx.app, '/api/profiles', { headers: account.headers });
    assert.equal(initial.status, 200);
    assert.equal(initial.body.profiles.length, 1);
    assert.equal(initial.body.profiles[0].isDefault, true);

    const created = await jsonRequest(ctx.app, '/api/profiles', {
      method: 'POST',
      headers: account.headers,
      body: { name: 'Kids', avatar: 'https://example.com/kids.png' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.profile.name, 'Kids');
    assert.equal(created.body.profile.isDefault, false);
    assert.equal(created.body.profile.avatar, 'https://example.com/kids.png');

    const listed = await jsonRequest(ctx.app, '/api/profiles', { headers: account.headers });
    assert.equal(listed.body.profiles.length, 2);

    const renamed = await jsonRequest(ctx.app, `/api/profiles/${created.body.profile.id}`, {
      method: 'PATCH',
      headers: account.headers,
      body: { name: 'Little Ones', avatar: null },
    });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.profile.name, 'Little Ones');
    assert.equal(renamed.body.profile.avatar, null);

    const noName = await jsonRequest(ctx.app, '/api/profiles', {
      method: 'POST',
      headers: account.headers,
      body: {},
    });
    assert.equal(noName.status, 400);
    assert.equal(noName.body.error.code, 'bad_request');

    // assertOwner rejects both non-members and unknown profiles with 403,
    // so a foreign profile id cannot be used to probe existence.
    const foreign = await jsonRequest(ctx.app, '/api/profiles/prf_does_not_exist', {
      method: 'PATCH',
      headers: account.headers,
      body: { name: 'Nope' },
    });
    assert.equal(foreign.status, 403);
  } finally {
    await ctx.close();
  }
});

test('profile sharing is owner-only and lists members with roles', async () => {
  const ctx = await createTestContext();
  try {
    const owner = await seedAccount(ctx.services, ctx.config, { googleSub: 'owner-sub' });
    const guest = await seedAccount(ctx.services, ctx.config, { googleSub: 'guest-sub', email: 'guest@example.com' });

    const invite = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}/invites`, {
      method: 'POST',
      headers: owner.headers,
      body: { role: 'member' },
    });
    assert.equal(invite.status, 201, JSON.stringify(invite.body));

    const join = await jsonRequest(ctx.app, '/api/profiles/join', {
      method: 'POST',
      headers: guest.headers,
      body: { code: invite.body.code },
    });
    assert.equal(join.status, 201, JSON.stringify(join.body));
    assert.equal(join.body.profile.id, owner.profileId);

    const members = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}/members`, {
      headers: owner.headers,
    });
    assert.equal(members.status, 200);
    assert.equal(members.body.members.length, 2);
    const bySub = new Map(
      members.body.members.map((member: { googleSub: string; role: string }) => [member.googleSub, member.role]),
    );
    assert.equal(bySub.get('owner-sub'), 'owner');
    assert.equal(bySub.get('guest-sub'), 'member');
    assert.ok(members.body.members[0].createdAt);

    // A plain member may use the profile but cannot administer it.
    const guestSeesMembers = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}/members`, {
      headers: guest.headers,
    });
    assert.equal(guestSeesMembers.status, 403);

    const guestInvites = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}/invites`, {
      method: 'POST',
      headers: guest.headers,
      body: { role: 'owner' },
    });
    assert.equal(guestInvites.status, 403);

    const guestRenames = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}`, {
      method: 'PATCH',
      headers: guest.headers,
      body: { name: 'Hijacked' },
    });
    assert.equal(guestRenames.status, 403);
  } finally {
    await ctx.close();
  }
});

test('removing a member revokes their sessions on that profile', async () => {
  const ctx = await createTestContext();
  try {
    const owner = await seedAccount(ctx.services, ctx.config, { googleSub: 'owner-sub' });
    const guest = await seedAccount(ctx.services, ctx.config, { googleSub: 'guest-sub' });

    await ctx.services.auth.acceptInvite(
      (await ctx.services.auth.createInvite(owner.profileId, owner.googleSub, { role: 'member' })).code,
      guest.googleSub,
      'guest@example.com',
    );

    const shared = await sharedProfileSession(ctx, {
      profileId: owner.profileId,
      googleSub: guest.googleSub,
    });

    const before = await jsonRequest(ctx.app, '/api/libraries', { headers: shared.headers });
    assert.equal(before.status, 200);
    assert.ok(before.body.libraries.length >= 1);

    const removed = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}/members/guest-sub`, {
      method: 'DELETE',
      headers: owner.headers,
    });
    assert.equal(removed.status, 204);

    const after = await jsonRequest(ctx.app, '/api/libraries', { headers: shared.headers });
    assert.equal(after.status, 401);
    assert.equal(after.body.error.details.code, 'session_revoked');

    // The last owner cannot be removed from their own profile.
    const selfRemoval = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}/members/owner-sub`, {
      method: 'DELETE',
      headers: owner.headers,
    });
    assert.equal(selfRemoval.status, 409);

    const unknown = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}/members/nobody`, {
      method: 'DELETE',
      headers: owner.headers,
    });
    assert.equal(unknown.status, 404);
  } finally {
    await ctx.close();
  }
});

test('invites enforce max uses, expiry, duplicates and unknown codes', async () => {
  const ctx = await createTestContext();
  try {
    const owner = await seedAccount(ctx.services, ctx.config, { googleSub: 'owner-sub' });
    const first = await seedAccount(ctx.services, ctx.config, { googleSub: 'first-sub' });
    const second = await seedAccount(ctx.services, ctx.config, { googleSub: 'second-sub' });
    const third = await seedAccount(ctx.services, ctx.config, { googleSub: 'third-sub' });

    const limited = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}/invites`, {
      method: 'POST',
      headers: owner.headers,
      body: { maxUses: 2 },
    });
    assert.equal(limited.status, 201);
    assert.equal(limited.body.maxUses, 2);
    assert.ok(limited.body.expiresAt);

    for (const account of [first, second]) {
      const join = await jsonRequest(ctx.app, '/api/profiles/join', {
        method: 'POST',
        headers: account.headers,
        body: { code: limited.body.code },
      });
      assert.equal(join.status, 201, JSON.stringify(join.body));
    }

    const exhausted = await jsonRequest(ctx.app, '/api/profiles/join', {
      method: 'POST',
      headers: third.headers,
      body: { code: limited.body.code },
    });
    assert.equal(exhausted.status, 410);

    // A fresh, multi-use invite still rejects an account that already joined.
    const open = await jsonRequest(ctx.app, `/api/profiles/${owner.profileId}/invites`, {
      method: 'POST',
      headers: owner.headers,
      body: { maxUses: 5 },
    });
    assert.equal(open.status, 201);

    const duplicate = await jsonRequest(ctx.app, '/api/profiles/join', {
      method: 'POST',
      headers: first.headers,
      body: { code: open.body.code },
    });
    assert.equal(duplicate.status, 409);

    const unknown = await jsonRequest(ctx.app, '/api/profiles/join', {
      method: 'POST',
      headers: third.headers,
      body: { code: 'nmi_does_not_exist' },
    });
    assert.equal(unknown.status, 404);

    const expiredInvite = await ctx.services.auth.createInvite(owner.profileId, owner.googleSub, { role: 'member' });
    await ctx.db.execute('UPDATE profile_invites SET expires_at = ? WHERE code = ?', [
      new Date(Date.now() - 60_000).toISOString(),
      expiredInvite.code,
    ]);

    const expired = await jsonRequest(ctx.app, '/api/profiles/join', {
      method: 'POST',
      headers: third.headers,
      body: { code: expiredInvite.code },
    });
    assert.equal(expired.status, 410);

    const missingCode = await jsonRequest(ctx.app, '/api/profiles/join', {
      method: 'POST',
      headers: third.headers,
      body: {},
    });
    assert.equal(missingCode.status, 400);
  } finally {
    await ctx.close();
  }
});

test('profile routes require authentication', async () => {
  const ctx = await createTestContext();
  try {
    for (const path of ['/api/profiles', '/api/profiles/prf_x/members']) {
      const response = await jsonRequest(ctx.app, path);
      assert.equal(response.status, 401, path);
      assert.equal(response.body.error.code, 'unauthorized');
    }

    const create = await jsonRequest(ctx.app, '/api/profiles', { method: 'POST', body: { name: 'Anon' } });
    assert.equal(create.status, 401);
  } finally {
    await ctx.close();
  }
});
