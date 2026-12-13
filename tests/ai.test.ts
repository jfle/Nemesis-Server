import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, seedAccount } from './helpers.js';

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
      const server = summary.providers.find((p: any) => p.source === 'server');
      assert.equal(server.id, 'deepseek');
      assert.equal(server.kind, 'deepseek');
      assert.equal(server.model, 'deepseek-flash');
      assert.equal(server.hasKey, true);
      assert.equal(server.keyTail, '');
      assert.doesNotMatch(JSON.stringify(summary), /sk-server-secret/);
    }

    // Paired players fetch the provider once, so the key is not typed per device.
    const config = await (await ctx.app.request('/api/ai/config', { headers: first.headers })).json() as any;
    const shared = config.providers.find((p: any) => p.source === 'server');
    assert.equal(shared.key, 'sk-server-secret');
    assert.equal(shared.kind, 'deepseek');
    assert.equal(shared.model, 'deepseek-flash');

    // A profile can still keep providers of its own; that does not remove the server one.
    const put = await ctx.app.request('/api/ai', {
      method: 'PUT', headers: json(first.headers),
      body: JSON.stringify({ providers: [{ id: 'openai', key: 'sk-profile-key' }] }),
    });
    assert.equal(put.status, 200);
    const after = await put.json() as any;
    assert.equal(after.providers.filter((p: any) => p.source === 'server').length, 1);
    assert.equal(after.providers.filter((p: any) => p.source === 'profile').length, 1);
    assert.doesNotMatch(JSON.stringify(after), /sk-server-secret/);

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
