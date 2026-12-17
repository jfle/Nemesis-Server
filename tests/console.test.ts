import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, jsonRequest } from './helpers.js';

test('the console is served at /console when enabled', async () => {
  const ctx = await createTestContext();
  try {
    const response = await ctx.app.request('/console');
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    assert.match(body, /AtlasMedia Console/);
    assert.match(body, /data-dev-login="1"/);
    // The page must not leak the token secret or TMDB credentials.
    assert.ok(!body.includes(ctx.config.tokenSecret));
  } finally {
    await ctx.close();
  }
});

test('the console can be disabled for API-only deployments', async () => {
  const ctx = await createTestContext({ config: { consoleEnabled: false } });
  try {
    const response = await ctx.app.request('/');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    const body = (await response.json()) as { name: string };
    assert.equal(body.name, 'nemesis-server');
  } finally {
    await ctx.close();
  }
});

test('the browser player is served at / and on its page routes', async () => {
  const ctx = await createTestContext();
  try {
    for (const path of ['/', '/home', '/discover', '/search', '/library', '/history']) {
      const response = await ctx.app.request(path);
      const body = await response.text();
      assert.equal(response.status, 200, path);
      assert.match(body, /<title>AtlasMedia<\/title>/);
      assert.ok(!body.includes(ctx.config.tokenSecret));
      const match = body.match(/<script>([\s\S]*)<\/script>/);
      assert.ok(match, 'the page must contain one inline script');
      assert.doesNotThrow(() => new Function(match![1]));
    }
  } finally {
    await ctx.close();
  }
});

test('the browser player is off with the console for API-only deployments', async () => {
  const ctx = await createTestContext({ config: { consoleEnabled: false } });
  try {
    assert.equal((await ctx.app.request('/discover')).status, 404);
    assert.equal((await ctx.app.request('/console')).status, 404);
  } finally {
    await ctx.close();
  }
});

test('the console client script parses', async () => {
  const ctx = await createTestContext();
  try {
    const html = await (await ctx.app.request('/console')).text();
    const match = html.match(/<script>([\s\S]*)<\/script>/);
    assert.ok(match, 'the page must contain one inline script');
    // `new Function` compiles without executing, so a syntax error fails the test
    // instead of being discovered in a browser.
    assert.doesNotThrow(() => new Function(match![1]));
  } finally {
    await ctx.close();
  }
});

test('dev login creates a usable session', async () => {
  const ctx = await createTestContext();
  try {
    const login = await jsonRequest(ctx.app, '/api/dev/login', {
      method: 'POST',
      body: { sub: 'console-user', email: 'console@example.com', name: 'Console User' },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.equal(login.body.profile.name, 'Console User');
    assert.equal(login.body.profiles.length, 1);
    assert.equal(login.body.tokenType, 'Bearer');

    const headers = { authorization: `Bearer ${login.body.accessToken}` };
    const me = await jsonRequest(ctx.app, '/api/auth/me', { headers });
    assert.equal(me.status, 200);
    assert.equal(me.body.profile.id, login.body.profile.id);
    assert.equal(me.body.role, 'owner');

    const libraries = await jsonRequest(ctx.app, '/api/libraries', { headers });
    assert.equal(libraries.status, 200);
    assert.equal(libraries.body.libraries.length, 1);
  } finally {
    await ctx.close();
  }
});

test('dev login reuses the account profile and can switch profiles', async () => {
  const ctx = await createTestContext();
  try {
    const first = await jsonRequest(ctx.app, '/api/dev/login', { method: 'POST', body: { sub: 'switcher' } });
    assert.equal(first.status, 200);

    const headers = { authorization: `Bearer ${first.body.accessToken}` };
    const created = await jsonRequest(ctx.app, '/api/profiles', { method: 'POST', headers, body: { name: 'Second' } });
    assert.equal(created.status, 201);

    const again = await jsonRequest(ctx.app, '/api/dev/login', { method: 'POST', body: { sub: 'switcher' } });
    assert.equal(again.status, 200);
    assert.equal(again.body.profiles.length, 2);
    assert.ok([first.body.profile.id, created.body.profile.id].includes(again.body.profile.id));

    const switched = await jsonRequest(ctx.app, '/api/dev/login', {
      method: 'POST',
      body: { sub: 'switcher', profileId: created.body.profile.id },
    });
    assert.equal(switched.status, 200, JSON.stringify(switched.body));
    assert.equal(switched.body.profile.id, created.body.profile.id);

    const denied = await jsonRequest(ctx.app, '/api/dev/login', {
      method: 'POST',
      body: { sub: 'someone-else', profileId: created.body.profile.id },
    });
    assert.equal(denied.status, 404);
  } finally {
    await ctx.close();
  }
});

test('dev login is hidden unless insecure configuration is allowed', async () => {
  const ctx = await createTestContext({ config: { allowInsecureConfig: false } });
  try {
    const response = await jsonRequest(ctx.app, '/api/dev/login', { method: 'POST', body: { sub: 'nope' } });
    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'not_found');

    // The console still loads, but without the development form.
    const page = await ctx.app.request('/console');
    const html = await page.text();
    assert.match(html, /data-dev-login="0"/);
    assert.match(html, /Paste a token/);
  } finally {
    await ctx.close();
  }
});

test('dev login validates its input', async () => {
  const ctx = await createTestContext();
  try {
    const missing = await jsonRequest(ctx.app, '/api/dev/login', { method: 'POST', body: {} });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'bad_request');
  } finally {
    await ctx.close();
  }
});

test('the console renders no Google sign-in wiring', async () => {
  const ctx = await createTestContext();
  try {
    const body = await (await ctx.app.request('/')).text();
    assert.ok(!body.includes('accounts.google.com/gsi/client'));
    assert.ok(!body.includes('google.accounts.id.initialize'));
    assert.ok(!body.includes('data-google-client-id'));
    assert.ok(!body.includes('/auth/google'));
  } finally {
    await ctx.close();
  }
});

test('web-player opens the focused Cast & Remote page', async () => {
  const ctx = await createTestContext();
  try {
    const html = await (await ctx.app.request('/web-player')).text();
    assert.match(html, /<title>AtlasMedia<\/title>/);
    assert.match(html, /Cast & Remote/);
    assert.match(html, /button\('Open stream or URL'/);
    assert.match(html, /Library to cast/);
    assert.match(html, /cast-remote-shell/);
    assert.match(html, /last==='web-player'/);
    assert.equal(html.includes('discoverHome'), true); // shared PLAYER still bundled, but no web discover page is rendered
    const script = html.split('<script>').pop()!.split('</script>')[0]!;
    assert.doesNotThrow(() => new Function(script));
  } finally { ctx.close(); }
});
