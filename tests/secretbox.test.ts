import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { AiService } from '../src/ai/service.js';
import { loadConfig } from '../src/config.js';
import { SecretBox, isSealed, parseEncryptionKey } from '../src/util/secretbox.js';
import { createTestContext, seedAccount } from './helpers.js';

const newKey = () => randomBytes(32).toString('base64url');
const json = (headers: Record<string, string>) => ({ ...headers, 'content-type': 'application/json' });

test('sealed values round-trip, are unique and only open where they were sealed', async () => {
  const box = await SecretBox.create(newKey());
  const a = await box.seal('sk-secret', 'ctx-a');
  const b = await box.seal('sk-secret', 'ctx-a');
  assert.equal(isSealed(a), true);
  assert.notEqual(a, b);
  assert.doesNotMatch(a, /sk-secret/);
  assert.equal(await box.open(a, 'ctx-a'), 'sk-secret');
  await assert.rejects(box.open(a, 'ctx-b'));
  const other = await SecretBox.create(newKey());
  await assert.rejects(other.open(a, 'ctx-a'));
});

test('DATA_ENCRYPTION_KEY must be 32 bytes', () => {
  assert.throws(() => parseEncryptionKey('short'), /32 random bytes/);
  assert.throws(() => loadConfig({ NEMESIS_ALLOW_INSECURE_CONFIG: '1', DATA_ENCRYPTION_KEY: 'short' }), /32 random bytes/);
  assert.equal(loadConfig({ NEMESIS_ALLOW_INSECURE_CONFIG: '1' }).dataEncryptionKey, null);
});

test('profile provider keys are stored encrypted, still work and legacy plaintext is sealed', async (t) => {
  const key = newKey();
  const ctx = await createTestContext({ config: { dataEncryptionKey: key } });
  try {
    const owner = await seedAccount(ctx.services, ctx.config, { subject: 'sub-enc', email: 'enc@example.com' });
    const saved = await ctx.app.request('/api/ai', {
      method: 'PUT', headers: json(owner.headers),
      body: JSON.stringify({ providers: [{ id: 'openai', key: 'sk-profile-secret', enabled: true }] }),
    });
    assert.equal(saved.status, 200);
    assert.doesNotMatch(await saved.text(), /sk-profile-secret/);

    const row = await ctx.db.queryOne<{ providers: string; profile_id: string }>('SELECT profile_id, providers FROM profile_translation');
    assert.doesNotMatch(row!.providers, /sk-profile-secret/);
    assert.match(row!.providers, /enc:v1:/);

    // The sealed key is what the provider receives.
    const seen: string[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      seen.push((init.headers as Record<string, string>).Authorization);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ lines: ['x'] }) } }] });
    });
    const translated = await ctx.app.request('/api/ai/translate', {
      method: 'POST', headers: json(owner.headers), body: JSON.stringify({ lines: ['a'], language: 'Greek' }),
    });
    assert.equal(translated.status, 200);
    assert.equal(seen[0], 'Bearer sk-profile-secret');

    // A row written before encryption was enabled is sealed by the startup pass.
    await ctx.db.execute('UPDATE profile_translation SET providers = ? WHERE profile_id = ?', [
      JSON.stringify([{ id: 'openai', kind: 'openai', key: 'sk-legacy', model: 'gpt-4.1-mini', baseUrl: 'https://api.openai.com/v1', enabled: true }]),
      row!.profile_id,
    ]);
    const ai = new AiService(ctx.db, { dataEncryptionKey: key });
    assert.equal(await ai.sealStoredKeys(), 1);
    assert.equal(await ai.sealStoredKeys(), 0);
    const after = await ctx.db.queryOne<{ providers: string }>('SELECT providers FROM profile_translation');
    assert.doesNotMatch(after!.providers, /sk-legacy/);
    assert.match(after!.providers, /enc:v1:/);
  } finally {
    await ctx.close();
  }
});

test('without a key, behaviour is unchanged; a lost key degrades to "enter the key again"', async () => {
  const key = newKey();
  const ctx = await createTestContext({ config: { dataEncryptionKey: key } });
  try {
    const owner = await seedAccount(ctx.services, ctx.config, { subject: 'sub-lost', email: 'lost@example.com' });
    await ctx.app.request('/api/ai', {
      method: 'PUT', headers: json(owner.headers),
      body: JSON.stringify({ providers: [{ id: 'openai', key: 'sk-x', enabled: true }] }),
    });
    const wrong = new AiService(ctx.db, { dataEncryptionKey: newKey() });
    const summary = await wrong.summary((await ctx.db.queryOne<{ profile_id: string }>('SELECT profile_id FROM profile_translation'))!.profile_id, true);
    assert.equal(summary.providers[0].hasKey, false);

    const none = new AiService(ctx.db, {});
    const plain = await none.summary((await ctx.db.queryOne<{ profile_id: string }>('SELECT profile_id FROM profile_translation'))!.profile_id, true);
    assert.equal(plain.providers[0].hasKey, false);
  } finally {
    await ctx.close();
  }
});
