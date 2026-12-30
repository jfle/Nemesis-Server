import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMigrations, loadMigrations } from '../src/db/migrate.js';
import { SqliteDatabase } from '../src/db/sqlite.js';
import { createTestContext, jsonRequest, migrationsDir, type TestContext } from './helpers.js';

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const signIn = (ctx: TestContext, haUserId: string, displayName: string) =>
  ctx.services.auth.loginWithHomeAssistant({ haUserId, displayName });

async function pair(ctx: TestContext, token: string, platform: string, body: Record<string, unknown> = {}) {
  const start = await jsonRequest(ctx.app, '/api/auth/device/start', { method: 'POST', body: { deviceName: 'Tablet', platform } });
  const pending = await jsonRequest(ctx.app, '/api/auth/device/pending', { headers: bearer(token) });
  const approved = await jsonRequest(ctx.app, '/api/auth/device/approve', {
    method: 'POST', headers: bearer(token), body: { userCode: start.body.userCode, ...body },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const granted = await jsonRequest(ctx.app, '/api/auth/device/token', { method: 'POST', body: { deviceCode: start.body.deviceCode } });
  assert.equal(granted.status, 200, JSON.stringify(granted.body));
  const me = await jsonRequest(ctx.app, '/api/auth/me', { headers: bearer(granted.body.accessToken) });
  return { pending: pending.body.devices[0], approved: approved.body, granted: granted.body, me: me.body };
}

test('every Home Assistant user gets an own empty profile and only the first is the master', async () => {
  const ctx = await createTestContext();
  try {
    const yannis = await signIn(ctx, 'u1', 'Yannis');
    const ioanna = await signIn(ctx, 'u2', 'Ioanna');
    assert.equal(yannis.profile.isMaster, true);
    assert.equal(ioanna.profile.isMaster, false);
    assert.notEqual(ioanna.profile.id, yannis.profile.id);
    const libraries = await jsonRequest(ctx.app, '/api/libraries', { headers: bearer(ioanna.accessToken) });
    assert.equal(libraries.body.libraries.length, 1);
  } finally {
    await ctx.close();
  }
});

test('players join the master profile whoever approves them, without owner rights for outsiders', async () => {
  const ctx = await createTestContext();
  try {
    const yannis = await signIn(ctx, 'u1', 'Yannis');
    const ioanna = await signIn(ctx, 'u2', 'Ioanna');

    const byIoanna = await pair(ctx, ioanna.accessToken, 'android');
    assert.equal(byIoanna.pending.profileName, 'Yannis');
    assert.equal(byIoanna.pending.ownProfile, false);
    assert.equal(byIoanna.approved.profileName, 'Yannis');
    assert.equal(byIoanna.me.profile.id, yannis.profile.id);
    assert.equal(byIoanna.me.role, 'member');

    const byYannis = await pair(ctx, yannis.accessToken, 'androidtv');
    assert.equal(byYannis.me.profile.id, yannis.profile.id);
    assert.equal(byYannis.me.role, 'owner');

    // Approving a player does not make Ioanna a member of the master profile.
    assert.deepEqual((await signIn(ctx, 'u2', 'Ioanna')).profiles.map((p) => p.id), [ioanna.profile.id]);
  } finally {
    await ctx.close();
  }
});

test('browsers, and players on request, join the approver own profile', async () => {
  const ctx = await createTestContext();
  try {
    await signIn(ctx, 'u1', 'Yannis');
    const ioanna = await signIn(ctx, 'u2', 'Ioanna');
    assert.equal((await pair(ctx, ioanna.accessToken, 'web')).me.profile.id, ioanna.profile.id);
    assert.equal((await pair(ctx, ioanna.accessToken, 'android', { ownProfile: true })).me.profile.id, ioanna.profile.id);
    // Accounts from outside Home Assistant cannot reach the master profile by pairing.
    const local = await ctx.services.auth.loginAsDev({ sub: 'someone', name: 'Someone' });
    assert.equal((await pair(ctx, local.accessToken, 'android')).me.profile.id, local.profile.id);
  } finally {
    await ctx.close();
  }
});

test('a shared browser does not keep the previous Home Assistant user signed in', async () => {
  const ctx = await createTestContext({ ingressUser: { id: 'u2', username: null, displayName: 'Ioanna' } });
  try {
    const yannis = await signIn(ctx, 'u1', 'Yannis');
    const stale = await jsonRequest(ctx.app, '/api/auth/me', { headers: bearer(yannis.accessToken) });
    assert.equal(stale.status, 401);
    const own = await jsonRequest(ctx.app, '/api/auth/ingress', {
      method: 'POST', headers: { 'x-nemesis-ingress': '1', 'sec-fetch-site': 'same-origin' },
    });
    const me = await jsonRequest(ctx.app, '/api/auth/me', { headers: bearer(own.body.accessToken) });
    assert.equal(me.status, 200);
    assert.equal(me.body.profile.name, 'Ioanna');
  } finally {
    await ctx.close();
  }
});

test('the migration flags the profile the players use and removes only the accidental claimer', async () => {
  const db = new SqliteDatabase({ filename: ':memory:', memory: true });
  try {
    const all = loadMigrations(migrationsDir);
    await applyMigrations(db, all.filter((m) => m.id < '0009'));
    const profile = (id: string, at: string) => db.execute(
      'INSERT INTO profiles (id, name, is_default, created_at, updated_at) VALUES (?, ?, 1, ?, ?)', [id, id, at, at]);
    const member = (id: string, subject: string, at: string, used: string) => db.execute(
      "INSERT INTO profile_members (profile_id, subject, role, created_at, last_used_at) VALUES (?, ?, 'owner', ?, ?)", [id, subject, at, used]);
    const session = (id: string, profileId: string, subject: string, platform: string) => db.execute(
      `INSERT INTO sessions (id, profile_id, subject, platform, created_at, last_seen_at, expires_at, refresh_ttl_days)
       VALUES (?, ?, ?, ?, '2026-01-05', '2026-01-05', '2099-01-01', 30)`, [id, profileId, subject, platform]);
    await profile('older', '2026-01-01');
    await profile('main', '2026-01-02');
    await member('older', 'ha:other', '2026-01-01', '2026-01-09');
    await member('main', 'local-user', '2026-01-02', '2026-01-02');
    await member('main', 'ha:claimer', '2026-01-03', '2026-01-04');
    await member('main', 'ha:yannis', '2026-01-04', '2026-01-08');
    await member('main', 'ha:guest', '2026-01-05', '2026-01-05');
    await session('tv', 'main', 'ha:yannis', 'androidtv');
    await session('claimed', 'main', 'ha:claimer', 'ingress');
    await session('web', 'older', 'ha:other', 'ingress');

    await applyMigrations(db, all);
    assert.deepEqual((await db.query<{ id: string }>('SELECT id FROM profiles WHERE is_master = 1')).map((r) => r.id), ['main']);
    assert.deepEqual(
      (await db.query<{ subject: string }>("SELECT subject FROM profile_members WHERE profile_id = 'main' ORDER BY subject")).map((r) => r.subject),
      ['ha:guest', 'ha:yannis', 'local-user']);
    assert.deepEqual((await db.query<{ id: string }>('SELECT id FROM sessions WHERE revoked_at IS NOT NULL')).map((r) => r.id), ['claimed']);
  } finally {
    await db.close();
  }
});
