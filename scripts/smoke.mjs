#!/usr/bin/env node
/**
 * End-to-end smoke test for the compiled server.
 *
 *   npm run build && npm run smoke
 *
 * Boots `dist/entries/node.js` on an ephemeral port against a throwaway
 * database, then checks the routes a client hits before it is signed in.
 * Exits non-zero on the first failure and prints the server log tail.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const entry = resolve(here, '../dist/entries/node.js');

if (!existsSync(entry)) {
  console.error(`Missing ${entry}\nRun "npm run build" first.`);
  process.exit(1);
}

const port = 18_000 + (process.pid % 2_000);
const baseUrl = `http://127.0.0.1:${port}`;
const workDir = mkdtempSync(join(tmpdir(), 'nemesis-smoke-'));

let log = '';
const child = spawn(process.execPath, [entry], {
  env: {
    ...process.env,
    NEMESIS_ALLOW_INSECURE_CONFIG: '1',
    NEMESIS_DB_PATH: join(workDir, 'smoke.db'),
    PORT: String(port),
    HOST: '127.0.0.1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

for (const stream of [child.stdout, child.stderr]) {
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    log += chunk;
    if (log.length > 8_000) log = log.slice(-8_000);
  });
}

let exited = false;
child.on('exit', () => {
  exited = true;
});

const failures = [];

function check(name, condition, detail) {
  if (condition) {
    console.log(`  ok   ${name}`);
  } else {
    console.error(`  FAIL ${name}${detail === undefined ? '' : ` — ${detail}`}`);
    failures.push(name);
  }
}

async function request(path, init = {}) {
  const response = await fetch(`${baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(5_000) });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, headers: response.headers, body };
}

async function waitForHealth() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (exited) throw new Error('server exited before becoming ready');
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
  }
  throw new Error('server did not become healthy within 20s');
}

try {
  console.log(`smoke: starting ${entry} on ${baseUrl}`);
  await waitForHealth();

  const health = await request('/health');
  check('GET /health is 200', health.status === 200, `status ${health.status}`);
  check('GET /health reports ok', health.body?.status === 'ok', JSON.stringify(health.body));
  check('GET /health reaches the database', health.body?.checks?.database === 'ok', JSON.stringify(health.body?.checks));

  const root = await request('/');
  check('GET / is 200', root.status === 200, `status ${root.status}`);
  check(
    'GET / serves the browser player as HTML',
    (root.headers.get('content-type') ?? '').includes('text/html'),
    root.headers.get('content-type'),
  );
  check(
    'the browser player is self-contained',
    typeof root.body === 'string' && root.body.includes('<title>AtlasMedia Player</title>') && root.body.includes('<script>'),
    typeof root.body === 'string' ? `${root.body.length} bytes` : typeof root.body,
  );

  const consolePage = await request('/console');
  check('GET /console is 200', consolePage.status === 200, `status ${consolePage.status}`);
  check(
    'the console is self-contained',
    typeof consolePage.body === 'string' && consolePage.body.includes('AtlasMedia Console') && consolePage.body.includes('<script>'),
    typeof consolePage.body === 'string' ? `${consolePage.body.length} bytes` : typeof consolePage.body,
  );

  const index = await request('/api');
  check('GET /api is 200', index.status === 200, `status ${index.status}`);
  check('GET /api lists endpoints', index.body?.endpoints?.auth?.length > 0, JSON.stringify(index.body?.endpoints));

  const unauthorized = await request('/api/libraries');
  check('unauthenticated request is 401', unauthorized.status === 401, `status ${unauthorized.status}`);
  check('401 uses the error envelope', unauthorized.body?.error?.code === 'unauthorized', JSON.stringify(unauthorized.body));
  check('401 carries a request id', typeof unauthorized.body?.requestId === 'string');

  const preflight = await request('/api/libraries', {
    method: 'OPTIONS',
    headers: {
      origin: 'http://localhost',
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization',
    },
  });
  check('CORS preflight is 204', preflight.status === 204, `status ${preflight.status}`);
  check(
    'CORS allows any origin',
    preflight.headers.get('access-control-allow-origin') === '*',
    preflight.headers.get('access-control-allow-origin') ?? 'missing',
  );

  const notFound = await request('/api/not-a-route');
  check('unknown route is 404', notFound.status === 404, `status ${notFound.status}`);
  check('404 uses the error envelope', notFound.body?.error?.code === 'not_found', JSON.stringify(notFound.body));
} catch (error) {
  console.error(`smoke: ${error instanceof Error ? error.message : error}`);
  failures.push('bootstrap');
} finally {
  if (!exited) {
    child.kill('SIGTERM');
    await new Promise((resolveExit) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolveExit();
      }, 5_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolveExit();
      });
    });
  }
  rmSync(workDir, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\nsmoke: ${failures.length} check(s) failed`);
  if (log.trim()) console.error(`--- server log ---\n${log.trim()}`);
  process.exit(1);
}

console.log('\nsmoke: all checks passed');
