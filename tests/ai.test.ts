import test from 'node:test';
import assert from 'node:assert/strict';
import { loadMigrations, applyMigrations } from '../src/db/migrate.js';
import { SqliteDatabase } from '../src/db/sqlite.js';
import { createTestContext, memberAccount, migrationsDir, seedAccount } from './helpers.js';

const json = (headers: Record<string, string>) => ({ ...headers, 'content-type': 'application/json' });

test('one DeepSeek key in the server settings serves every profile and never reaches a client', async (t) => {
  const ctx = await createTestContext({ config: { deepseekApiKey: 'sk-server-secret', deepseekModel: 'deepseek-flash' } });
  try {
    const first = await seedAccount(ctx.services, ctx.config, { subject: 'sub-one', email: 'one@example.com' });
    const second = await seedAccount(ctx.services, ctx.config, { subject: 'sub-two', email: 'two@example.com' });

    for (const account of [first, second]) {
      const summary = await (await ctx.app.request('/api/ai', { headers: account.headers })).json() as any;
      assert.equal(summary.configured, true);
      assert.equal(summary.server, true);
      assert.equal(summary.editable, true);
      const server = summary.providers.find((p: any) => p.source === 'server');
      assert.equal(server.id, 'deepseek');
      assert.equal(server.kind, 'deepseek');
      assert.equal(server.model, 'deepseek-flash');
      assert.equal(server.hasKey, true);
      assert.equal(server.keyTail, undefined);
      assert.doesNotMatch(JSON.stringify(summary), /sk-server-secret/);
    }

    // Translation runs from the server: the provider sees the server key, the client never does.
    const seen: Array<{ url: string; init: RequestInit }> = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ lines: ['Good evening translated'] }) } }] });
    });
    const response = await ctx.app.request('/api/ai/translate', {
      method: 'POST', headers: json(second.headers),
      body: JSON.stringify({ lines: ['Good evening'], language: 'Greek' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { lines: ['Good evening translated'] });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, 'https://api.deepseek.com/v1/chat/completions');
    const headers = seen[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer sk-server-secret');
    const body = JSON.parse(String(seen[0].init.body));
    assert.deepEqual(body.thinking, { type: 'disabled' });

    // A profile can still keep providers of its own; that does not remove the server one.
    const put = await ctx.app.request('/api/ai', {
      method: 'PUT', headers: json(first.headers),
      body: JSON.stringify({ providers: [{ id: 'openai', key: 'sk-profile-key' }] }),
    });
    assert.equal(put.status, 200);
    const after = await put.json() as any;
    assert.equal(after.providers.filter((p: any) => p.source === 'server').length, 1);
    assert.equal(after.providers.filter((p: any) => p.source === 'profile').length, 1);
    assert.doesNotMatch(JSON.stringify(after), /sk-server-secret|sk-profile-key/);

    // Paired players translate through the server now; the old key download endpoint is gone.
    const legacy = await ctx.app.request('/api/ai/config', { headers: first.headers });
    assert.equal(legacy.status, 410);
    assert.doesNotMatch(await legacy.text(), /sk-server-secret|sk-profile-key/);
  } finally {
    await ctx.close();
  }
});

test('a profile provider with the same id as the server key is not tried as a fallback', async (t) => {
  const ctx = await createTestContext({ config: { deepseekApiKey: 'sk-server-secret', deepseekModel: 'deepseek-flash' } });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const put = await ctx.app.request('/api/ai', {
      method: 'PUT', headers: json(account.headers),
      body: JSON.stringify({ providers: [{ id: 'deepseek', key: 'sk-stale-profile' }] }),
    });
    assert.equal(put.status, 200);
    const summary = await (await ctx.app.request('/api/ai', { headers: account.headers })).json() as any;
    assert.deepEqual(summary.providers.map((p: any) => p.id), ['deepseek']);
    assert.equal(summary.providers[0].source, 'server');

    const seen: string[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      seen.push((init.headers as Record<string, string>).Authorization);
      return Response.json({ error: { message: 'unauthorized' } }, { status: 401 });
    });
    const response = await ctx.app.request('/api/ai/translate', {
      method: 'POST', headers: json(account.headers),
      body: JSON.stringify({ lines: ['Good evening'], language: 'Greek' }),
    });
    assert.equal(response.status, 502);
    assert.deepEqual(seen, ['Bearer sk-server-secret']);
  } finally {
    await ctx.close();
  }
});

test('an incomplete provider reply is retried by splitting the batch on the same provider', async (t) => {
  const ctx = await createTestContext({ config: { deepseekApiKey: 'sk-server-secret', deepseekModel: 'deepseek-flash' } });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const calls: number[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const prompt = String(body.messages?.[0]?.content ?? '');
      const payload = JSON.parse(prompt.slice(prompt.lastIndexOf('{')));
      const lines = payload.lines as string[];
      calls.push(lines.length);
      const translated = lines.length > 2 ? ['GR ' + lines[0]] : lines.map(x => 'GR ' + x);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ lines: translated }) } }] });
    });
    const response = await ctx.app.request('/api/ai/translate', {
      method: 'POST', headers: json(account.headers),
      body: JSON.stringify({ lines: ['One', 'Two', 'Three', 'Four'], language: 'Greek' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { lines: ['GR One', 'GR Two', 'GR Three', 'GR Four'] });
    assert.deepEqual(calls, [4, 2, 2]);
  } finally {
    await ctx.close();
  }
});

test('a provider reply with invalid JSON is retried with smaller batches', async (t) => {
  const ctx = await createTestContext({ config: { deepseekApiKey: 'sk-server-secret', deepseekModel: 'deepseek-flash' } });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const calls: number[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const prompt = String(body.messages?.[0]?.content ?? '');
      const lines = JSON.parse(prompt.slice(prompt.lastIndexOf('{'))).lines as string[];
      calls.push(lines.length);
      const content = lines.length > 1 ? '{"lines": ["cut off' : JSON.stringify({ lines: lines.map(x => 'GR ' + x) });
      return Response.json({ choices: [{ message: { content } }] });
    });
    const response = await ctx.app.request('/api/ai/translate', {
      method: 'POST', headers: json(account.headers),
      body: JSON.stringify({ lines: ['One', 'Two'], language: 'Greek' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { lines: ['GR One', 'GR Two'] });
    assert.deepEqual(calls, [2, 1, 1]);
  } finally {
    await ctx.close();
  }
});

test('without a server key, translation reports that nothing is configured', async () => {
  const ctx = await createTestContext();
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const summary = await (await ctx.app.request('/api/ai', { headers: account.headers })).json() as any;
    assert.equal(summary.configured, false);
    assert.equal(summary.server, false);
    assert.equal(summary.editable, true);
    assert.deepEqual(summary.providers, []);
    const response = await ctx.app.request('/api/ai/translate', {
      method: 'POST', headers: json(account.headers),
      body: JSON.stringify({ lines: ['Good evening'], language: 'Greek' }),
    });
    assert.equal(response.status, 400);
  } finally {
    await ctx.close();
  }
});

test('TRANSLATION_PROVIDERS fixes the provider order for every client', async (t) => {
  const providers = JSON.stringify([
    { id: 'openai', key: 'sk-first', model: 'gpt-flex' },
    { id: 'deepseek', key: 'sk-second', model: 'deepseek-flash' },
  ]);
  const ctx = await createTestContext({ config: { translationProviders: providers } });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const summary = await (await ctx.app.request('/api/ai', { headers: account.headers })).json() as any;
    assert.equal(summary.server, true);
    assert.equal(summary.editable, false);
    assert.deepEqual(summary.providers.map((p: any) => p.id), ['openai', 'deepseek']);
    assert.deepEqual(summary.providers.map((p: any) => p.source), ['server', 'server']);
    assert.doesNotMatch(JSON.stringify(summary), /sk-first|sk-second/);

    // The profile owner cannot replace a list the administrator fixed.
    const put = await ctx.app.request('/api/ai', {
      method: 'PUT', headers: json(account.headers),
      body: JSON.stringify({ providers: [{ id: 'gemini', key: 'sk-other' }] }),
    });
    assert.equal(put.status, 400);

    const seen: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      seen.push(url);
      if (seen.length === 1) return Response.json({ error: { message: 'temporary' } }, { status: 503 });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ lines: ['Good evening translated'] }) } }] });
    });
    const response = await ctx.app.request('/api/ai/translate', {
      method: 'POST', headers: json(account.headers),
      body: JSON.stringify({ lines: ['Good evening'], language: 'Greek' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { lines: ['Good evening translated'] });
    assert.deepEqual(seen, ['https://api.openai.com/v1/chat/completions', 'https://api.deepseek.com/v1/chat/completions']);
  } finally {
    await ctx.close();
  }
});

test('OpenCode Go providers use the Go gateway with client headers and a stable session id', async (t) => {
  const providers = JSON.stringify([{ id: 'opencode-go', key: 'oc_sk_go', enabled: true }]);
  const ctx = await createTestContext({ config: { translationProviders: providers } });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    const summary = await (await ctx.app.request('/api/ai', { headers: account.headers })).json() as any;
    assert.equal(summary.configured, true);
    assert.equal(summary.server, true);
    assert.equal(summary.editable, false);
    assert.equal(summary.providers[0].id, 'opencode-go');
    assert.equal(summary.providers[0].label, 'OpenCode Go (server)');
    assert.equal(summary.providers[0].baseUrl, 'https://opencode.ai/inference/go/openai/v1');
    assert.equal(summary.providers[0].model, 'deepseek-v4.1-flash');
    assert.equal(summary.providers[0].hasKey, true);
    assert.doesNotMatch(JSON.stringify(summary), /oc_sk_go/);

    const seen: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ lines: ['Καλησπέρα'] }) } }] });
    });
    for (let i = 0; i < 2; i += 1) {
      const response = await ctx.app.request('/api/ai/translate', {
        method: 'POST', headers: json(account.headers),
        body: JSON.stringify({ lines: ['Good evening'], language: 'Greek' }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { lines: ['Καλησπέρα'] });
    }
    assert.equal(seen.length, 2);
    for (const call of seen) {
      assert.equal(call.url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
      assert.equal(call.headers.Authorization, 'Bearer oc_sk_go');
      assert.equal(call.headers['User-Agent'], 'atlasmedia-server/1.0');
      assert.match(call.headers['x-opencode-session'], /^ses_atlasmedia_[0-9a-f]{24}$/);
      assert.equal(call.body.model, 'deepseek-v4.1-flash');
      assert.deepEqual(call.body.response_format, { type: 'json_object' });
      assert.deepEqual(call.body.thinking, { type: 'disabled' });
    }
    assert.equal(seen[0].headers['x-opencode-session'], seen[1].headers['x-opencode-session']);
  } finally {
    await ctx.close();
  }
});

test('a failed provider response keeps its status and message for the logs', async (t) => {
  const ctx = await createTestContext({ config: { deepseekApiKey: 'sk-server-secret', deepseekModel: 'deepseek-flash' } });
  try {
    const account = await seedAccount(ctx.services, ctx.config);
    t.mock.method(globalThis, 'fetch', async () => Response.json(
      { type: 'error', error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' } }, { status: 403 },
    ));
    const response = await ctx.app.request('/api/ai/translate', {
      method: 'POST', headers: json(account.headers),
      body: JSON.stringify({ lines: ['Good evening'], language: 'Greek' }),
    });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: { code: 'translation_failed', message: 'Server translation failed. Check the provider configuration and try again.' } });
  } finally {
    await ctx.close();
  }
});

test('only a profile owner can change the translation providers', async () => {
  const ctx = await createTestContext();
  try {
    const owner = await seedAccount(ctx.services, ctx.config, { subject: 'owner-sub' });
    const guest = await seedAccount(ctx.services, ctx.config, { subject: 'guest-sub', email: 'guest@example.com' });
    const invite = await ctx.app.request(`/api/profiles/${owner.profileId}/invites`, {
      method: 'POST', headers: json(owner.headers), body: JSON.stringify({ role: 'member' }),
    });
    assert.equal(invite.status, 201);
    const code = (await invite.json() as any).code;
    const join = await ctx.app.request('/api/profiles/join', {
      method: 'POST', headers: json(guest.headers), body: JSON.stringify({ code }),
    });
    assert.equal(join.status, 201);
    const memberHeaders = await memberAccount(ctx.services, ctx.config, owner.profileId, 'guest-sub');

    const summary = await (await ctx.app.request('/api/ai', { headers: memberHeaders })).json() as any;
    assert.equal(summary.editable, false);

    const put = await ctx.app.request('/api/ai', {
      method: 'PUT', headers: json(memberHeaders),
      body: JSON.stringify({ providers: [{ id: 'openai', key: 'sk-guest' }] }),
    });
    assert.equal(put.status, 403);
  } finally {
    await ctx.close();
  }
});

test('stored profile providers move out of the settings clients can read', async () => {
  const db = new SqliteDatabase({ filename: ':memory:', memory: true });
  try {
    const migrations = loadMigrations(migrationsDir);
    await applyMigrations(db, migrations.filter((m) => m.id < '0007'));
    const now = new Date().toISOString();
    await db.execute(
      'INSERT INTO profiles (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ['prf_legacy', 'Legacy', now, now],
    );
    await db.execute(
      'INSERT INTO profile_settings (profile_id, settings, updated_at) VALUES (?, ?, ?)',
      ['prf_legacy', JSON.stringify({ theme: 'dark', ai: [{ id: 'openai', kind: 'openai', key: 'sk-old', model: 'gpt', baseUrl: 'https://api.openai.com/v1' }] }), now],
    );

    await applyMigrations(db, migrations.filter((m) => m.id === '0007_profile_translation.sql'));

    const moved = await db.queryOne<{ providers: string }>(
      'SELECT providers FROM profile_translation WHERE profile_id = ?', ['prf_legacy'],
    );
    assert.deepEqual(JSON.parse(moved?.providers ?? '[]').map((p: any) => p.id), ['openai']);
    const settings = await db.queryOne<{ settings: string }>(
      'SELECT settings FROM profile_settings WHERE profile_id = ?', ['prf_legacy'],
    );
    assert.deepEqual(JSON.parse(settings!.settings), { theme: 'dark' });
  } finally {
    await db.close();
  }
});
