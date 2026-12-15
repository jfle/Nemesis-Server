import test from 'node:test';
import assert from 'node:assert/strict';
import { FixedWindowRateLimiter, clientAddress } from '../src/http/ratelimit.js';
import { createTestContext, jsonRequest } from './helpers.js';

test('fixed window limiter allows, denies and resets', () => {
  const limiter = new FixedWindowRateLimiter(2, 1_000);

  const first = limiter.consume('client', 0);
  assert.equal(first.allowed, true);
  assert.equal(first.remaining, 1);

  const second = limiter.consume('client', 0);
  assert.equal(second.allowed, true);
  assert.equal(second.remaining, 0);

  const denied = limiter.consume('client', 500);
  assert.equal(denied.allowed, false);
  assert.equal(denied.remaining, 0);
  // 1000ms window started at 0, so 500ms in means 1s left after rounding up.
  assert.equal(denied.retryAfterSeconds, 1);

  const afterWindow = limiter.consume('client', 1_000);
  assert.equal(afterWindow.allowed, true);
  assert.equal(afterWindow.remaining, 1);

  // A different key has its own budget.
  assert.equal(limiter.consume('other', 1_000).allowed, true);
});

test('fixed window limiter evicts keys instead of growing without bound', () => {
  const limiter = new FixedWindowRateLimiter(1, 60_000, 2);

  assert.equal(limiter.consume('a', 0).allowed, true);
  assert.equal(limiter.consume('b', 0).allowed, true);
  assert.equal(limiter.consume('a', 0).allowed, false);

  // Adding a third key pushes the oldest bucket out, so `a` starts fresh.
  assert.equal(limiter.consume('c', 0).allowed, true);
  assert.equal(limiter.consume('a', 0).allowed, true);
});

test('login attempts are throttled with a Retry-After header', async () => {
  const ctx = await createTestContext({ config: { rateLimitEnabled: true, rateLimitAuthPerMinute: 2 } });
  try {
    // A body without refreshToken fails validation, which is enough to
    // consume the budget without exercising token rotation.
    const first = await jsonRequest(ctx.app, '/api/auth/refresh', { method: 'POST', body: {} });
    assert.equal(first.status, 400);
    assert.equal(first.body.error.code, 'bad_request');

    const second = await jsonRequest(ctx.app, '/api/auth/refresh', { method: 'POST', body: {} });
    assert.equal(second.status, 400);

    const third = await jsonRequest(ctx.app, '/api/auth/refresh', { method: 'POST', body: {} });
    assert.equal(third.status, 429);
    assert.equal(third.body.error.code, 'too_many_requests');
    assert.equal(typeof third.body.error.details.retryAfterSeconds, 'number');
    assert.ok(third.body.error.details.retryAfterSeconds >= 1);
    assert.ok(third.body.requestId);

    const fourth = await jsonRequest(ctx.app, '/api/auth/refresh', {
      method: 'POST',
      body: {},
      headers: { 'retry-after': '0' },
    });
    assert.equal(fourth.status, 429, 'the limiter must not reset on request headers');
  } finally {
    await ctx.close();
  }
});

test('each protected route has its own budget', async () => {
  const ctx = await createTestContext({
    config: { rateLimitEnabled: true, rateLimitAuthPerMinute: 1, rateLimitDevicePerMinute: 1 },
  });
  try {
    // Ingress bootstrap shares the auth bucket; outside ingress it 403s,
    // which is enough to consume the budget.
    assert.equal((await jsonRequest(ctx.app, '/api/auth/ingress', { method: 'POST', body: {} })).status, 403);
    assert.equal((await jsonRequest(ctx.app, '/api/auth/ingress', { method: 'POST', body: {} })).status, 429);

    // Exhausting ingress must not lock out device pairing or refresh.
    const start = await jsonRequest(ctx.app, '/api/auth/device/start', { method: 'POST', body: {} });
    assert.equal(start.status, 201, JSON.stringify(start.body));

    const refresh = await jsonRequest(ctx.app, '/api/auth/refresh', { method: 'POST', body: {} });
    assert.equal(refresh.status, 400);

    const token = await jsonRequest(ctx.app, '/api/auth/device/token', { method: 'POST', body: {} });
    assert.equal(token.status, 400);
    const tokenAgain = await jsonRequest(ctx.app, '/api/auth/device/token', { method: 'POST', body: {} });
    assert.equal(tokenAgain.status, 429);
  } finally {
    await ctx.close();
  }
});

test('clients are separated by forwarded address only when trusted', async () => {
  const untrusted = await createTestContext({ config: { rateLimitEnabled: true, rateLimitAuthPerMinute: 1 } });
  try {
    const first = await jsonRequest(untrusted.app, '/api/auth/refresh', {
      method: 'POST',
      body: {},
      headers: { 'x-forwarded-for': '203.0.113.1' },
    });
    assert.equal(first.status, 400);

    // TRUST_PROXY is off, so a spoofed header must not buy a new budget.
    const second = await jsonRequest(untrusted.app, '/api/auth/refresh', {
      method: 'POST',
      body: {},
      headers: { 'x-forwarded-for': '203.0.113.2' },
    });
    assert.equal(second.status, 429);
  } finally {
    await untrusted.close();
  }

  const trusted = await createTestContext({
    config: { rateLimitEnabled: true, rateLimitAuthPerMinute: 1, trustProxy: true },
  });
  try {
    const first = await jsonRequest(trusted.app, '/api/auth/refresh', {
      method: 'POST',
      body: {},
      headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' },
    });
    assert.equal(first.status, 400);

    const sameClient = await jsonRequest(trusted.app, '/api/auth/refresh', {
      method: 'POST',
      body: {},
      headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' },
    });
    assert.equal(sameClient.status, 429);

    const otherClient = await jsonRequest(trusted.app, '/api/auth/refresh', {
      method: 'POST',
      body: {},
      headers: { 'x-forwarded-for': '203.0.113.11' },
    });
    assert.equal(otherClient.status, 400);
  } finally {
    await trusted.close();
  }
});

test('the limiter can be disabled', async () => {
  const ctx = await createTestContext({
    config: { rateLimitEnabled: false, rateLimitAuthPerMinute: 1, rateLimitImportPerMinute: 1 },
  });
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await jsonRequest(ctx.app, '/api/auth/refresh', { method: 'POST', body: {} });
      assert.equal(response.status, 400);
    }
  } finally {
    await ctx.close();
  }
});

function fakeContext(headers: Record<string, string>, remoteAddress?: string) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    req: { header: (name: string) => lower[name.toLowerCase()] },
    env: { incoming: { socket: { remoteAddress } } },
  } as unknown as Parameters<typeof clientAddress>[0];
}

test('ingress requests are counted per Home Assistant user, not per proxy', () => {
  const viaSupervisor = (userId: string, peer = '172.30.32.2') =>
    clientAddress(fakeContext({ 'x-remote-user-id': userId }, peer), false);

  assert.equal(viaSupervisor('abc'), 'ha-user:abc');
  assert.equal(viaSupervisor('def'), 'ha-user:def');
  assert.equal(viaSupervisor('abc', '::ffff:172.30.32.2'), 'ha-user:abc');
});

test('a forged ingress user header from any other peer is ignored', () => {
  const forged = clientAddress(fakeContext({ 'x-remote-user-id': 'abc' }, '192.168.1.50'), false);
  assert.equal(forged, '192.168.1.50');

  // Without TRUST_PROXY a spoofed X-Forwarded-For still changes nothing.
  const spoofed = clientAddress(
    fakeContext({ 'x-remote-user-id': 'abc', 'x-forwarded-for': '203.0.113.9' }, '192.168.1.50'),
    false,
  );
  assert.equal(spoofed, '192.168.1.50');
});

test('the Supervisor proxy without a user header falls back to its own address', () => {
  assert.equal(clientAddress(fakeContext({}, '172.30.32.2'), false), '172.30.32.2');
});
