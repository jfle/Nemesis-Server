#!/usr/bin/env node
/**
 * Authenticated end-to-end test against the compiled server.
 *
 *   npm run build && npm run e2e
 *
 * Boots `dist/entries/node.js` on an ephemeral port with a throwaway database,
 * mints a session with `dist/scripts/dev-token.js` (no Google involved), then
 * walks the main flows over real HTTP: profile, library item, progress,
 * continue-watching, rating, favorites, list, Stremio import, stats, refresh
 * and logout. Prints the server log tail if anything fails.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverEntry = resolve(here, '../dist/entries/node.js');
const tokenEntry = resolve(here, '../dist/scripts/dev-token.js');

for (const [label, entry] of [
  ['server', serverEntry],
  ['dev-token', tokenEntry],
]) {
  if (!existsSync(entry)) {
    console.error(`Missing ${label} entry ${entry}\nRun "npm run build" first.`);
    process.exit(1);
  }
}

const port = 19_000 + (process.pid % 1_000);
const baseUrl = `http://127.0.0.1:${port}`;
const workDir = mkdtempSync(join(tmpdir(), 'nemesis-e2e-'));
const dbPath = join(workDir, 'e2e.db');

const childEnv = {
  ...process.env,
  NEMESIS_ALLOW_INSECURE_CONFIG: '1',
  NEMESIS_DB_PATH: dbPath,
  TOKEN_SECRET: 'e2e-token-secret-0123456789abcdef0123456789abcdef',
  PORT: String(port),
  HOST: '127.0.0.1',
  // The script makes a burst of requests from one address.
  RATE_LIMIT_DISABLED: '1',
  // No metadata credentials are configured, so matching is a no-op anyway.
  IMPORT_TMDB_LOOKUP_LIMIT: '0',
};

let log = '';
const child = spawn(process.execPath, [serverEntry], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });

for (const stream of [child.stdout, child.stderr]) {
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    log += chunk;
    if (log.length > 12_000) log = log.slice(-12_000);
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

function tail(value) {
  if (value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
}

async function request(path, { method = 'GET', token, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers }, signal: AbortSignal.timeout(5_000) };
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  const response = await fetch(`${baseUrl}${path}`, init);
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: response.status, headers: response.headers, body: parsed };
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

function mintToken(sub) {
  return new Promise((resolveRun, rejectRun) => {
    const tokenProcess = spawn(process.execPath, [tokenEntry, '--sub', sub, '--json'], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    tokenProcess.stdout.setEncoding('utf8');
    tokenProcess.stderr.setEncoding('utf8');
    tokenProcess.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    tokenProcess.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    tokenProcess.on('error', rejectRun);
    tokenProcess.on('exit', (code) => {
      if (code !== 0) {
        rejectRun(new Error(`dev-token exited ${code}: ${stderr.trim()}`));
        return;
      }
      try {
        resolveRun(JSON.parse(stdout));
      } catch {
        rejectRun(new Error(`dev-token did not print JSON: ${stdout.slice(0, 200)}`));
      }
    });
  });
}

try {
  console.log(`e2e: starting ${serverEntry} on ${baseUrl}`);
  await waitForHealth();

  const playerPage = await fetch(`${baseUrl}/`);
  const playerHtml = await playerPage.text();
  check('GET / serves the browser player', playerPage.status === 200 && playerHtml.includes('<title>AtlasMedia Player</title>'), `status ${playerPage.status}`);
  check('the browser player is self-contained', playerHtml.includes('<script>') && !playerHtml.includes('src="/'));

  const consolePage = await fetch(`${baseUrl}/console`);
  const html = await consolePage.text();
  check('GET /console serves the console', consolePage.status === 200 && (consolePage.headers.get('content-type') ?? '').includes('text/html'), `status ${consolePage.status}`);
  check('the console enables the development login', html.includes('data-dev-login="1"'));
  check('the console is self-contained', html.includes('AtlasMedia Console') && html.includes('<script>') && !html.includes('src="/'));

  const webLogin = await request('/api/dev/login', { method: 'POST', body: { sub: 'e2e-web', email: 'web@example.com' } });
  check('POST /api/dev/login is 200', webLogin.status === 200, `status ${webLogin.status} ${tail(webLogin.body)}`);
  const webMe = await request('/api/auth/me', { token: webLogin.body?.accessToken });
  check('the console login token works', webMe.status === 200, `status ${webMe.status} ${tail(webMe.body)}`);
  check('the console login creates a profile', typeof webMe.body?.profile?.id === 'string', tail(webMe.body));

  const session = await mintToken('e2e-sub');
  const token = session.accessToken;
  check('dev-token mints a session', typeof token === 'string' && token.length > 40);
  check('dev-token creates a default profile', typeof session.profileId === 'string' && session.profileId.startsWith('prf_'));

  // ---------------------------------------------------------------- identity
  const me = await request('/api/auth/me', { token });
  check('GET /api/auth/me is 200', me.status === 200, `status ${me.status} ${tail(me.body)}`);
  check('GET /api/auth/me resolves the profile', me.body?.profile?.id === session.profileId, tail(me.body));
  check('GET /api/auth/me reports the owner role', me.body?.role === 'owner', tail(me.body));

  const profiles = await request('/api/profiles', { token });
  check('GET /api/profiles is 200', profiles.status === 200, `status ${profiles.status}`);
  check('the first profile is the default', profiles.body?.profiles?.[0]?.isDefault === true, tail(profiles.body));

  // ---------------------------------------------------------------- profiles
  const createdProfile = await request('/api/profiles', {
    method: 'POST',
    token,
    body: { name: 'E2E Kids' },
  });
  check('POST /api/profiles is 201', createdProfile.status === 201, `status ${createdProfile.status} ${tail(createdProfile.body)}`);
  check(
    'a new profile is not the default',
    createdProfile.body?.profile?.isDefault === false,
    tail(createdProfile.body),
  );
  check(
    'a new profile returns camelCase fields',
    typeof createdProfile.body?.profile?.createdAt === 'string',
    tail(createdProfile.body),
  );

  const renamed = await request(`/api/profiles/${createdProfile.body?.profile?.id}`, {
    method: 'PATCH',
    token,
    body: { name: 'E2E Little Ones', avatar: null },
  });
  check('PATCH /api/profiles/:id renames', renamed.body?.profile?.name === 'E2E Little Ones', tail(renamed.body));

  // ---------------------------------------------------------------- library
  const libraries = await request('/api/libraries', { token });
  const library = libraries.body?.libraries?.[0];
  check('GET /api/libraries is 200', libraries.status === 200, `status ${libraries.status}`);
  check('the default profile has a library', typeof library?.id === 'string', tail(libraries.body));

  const added = await request(`/api/libraries/${library.id}/items`, {
    method: 'POST',
    token,
    body: {
      mediaType: 'movie',
      tmdbId: '603',
      title: 'The Matrix',
      year: 1999,
      genres: ['Action'],
      externalIds: { imdb: 'tt0133093' },
    },
  });
  check('POST library item is 201', added.status === 201, `status ${added.status} ${tail(added.body)}`);
  check('the item keeps its TMDB id', added.body?.item?.tmdbId === '603', tail(added.body));
  check('a new item starts unwatched', added.body?.item?.state?.watched === false, tail(added.body));
  const itemId = added.body?.item?.id;

  const duplicated = await request(`/api/libraries/${library.id}/items`, {
    method: 'POST',
    token,
    body: { mediaType: 'movie', tmdbId: '603', title: 'The Matrix (dup)' },
  });
  check('re-adding the same title updates instead of duplicating', duplicated.status === 201, `status ${duplicated.status}`);
  const page = await request(`/api/libraries/${library.id}/items?limit=10`, { token });
  check('the library holds one copy', page.body?.total === 1, tail(page.body));

  const hidden = await request(`/api/library/items/${itemId}/state`, {
    method: 'PATCH',
    token,
    body: { noNotif: true },
  });
  check('PATCH item state accepts noNotif', hidden.body?.item?.state?.noNotif === true, tail(hidden.body));

  // ---------------------------------------------------------------- history
  const progress = await request('/api/viewing/events', {
    method: 'POST',
    token,
    body: {
      mediaType: 'movie',
      tmdbId: '603',
      eventType: 'progress',
      positionSeconds: 1200,
      durationSeconds: 8160,
    },
  });
  check('POST viewing event is 201', progress.status === 201, `status ${progress.status} ${tail(progress.body)}`);
  check('the event is stored', progress.body?.event?.tmdbId === '603', tail(progress.body));

  const continueWatching = await request('/api/history/continue-watching', { token });
  const entry = continueWatching.body?.items?.find((row) => row.tmdbId === '603');
  check('continue-watching lists the title', Boolean(entry), tail(continueWatching.body));
  check('progress is derived from the event', entry?.progress > 0.1 && entry?.progress < 0.2, tail(entry));

  const itemAfterEvent = await request(`/api/library/items/${itemId}`, { token });
  check('the library item sees the derived progress', itemAfterEvent.body?.item?.state?.progress > 0.1, tail(itemAfterEvent.body));

  const history = await request('/api/history?limit=10', { token });
  check('GET /api/history is 200', history.status === 200, `status ${history.status}`);
  check('history contains the target', history.body?.items?.some((row) => row.tmdbId === '603'), tail(history.body));

  const stats = await request('/api/history/stats?days=30', { token });
  check('stats count the event', (stats.body?.totals?.events ?? 0) >= 1, tail(stats.body));

  // ---------------------------------------------------------------- ratings
  const rating = await request('/api/ratings', {
    method: 'PUT',
    token,
    body: { mediaType: 'movie', tmdbId: '603', rating: 8.5 },
  });
  check('PUT /api/ratings is 200', rating.status === 200, `status ${rating.status} ${tail(rating.body)}`);
  check('the rating is stored', rating.body?.rating?.rating === 8.5, tail(rating.body));

  const readRating = await request('/api/ratings/movie/603', { token });
  check('GET rating round-trips', readRating.body?.rating?.rating === 8.5, tail(readRating.body));

  const favorite = await request('/api/favorites', {
    method: 'PUT',
    token,
    body: { mediaType: 'movie', tmdbId: '603' },
  });
  check('PUT /api/favorites is 201', favorite.status === 201, `status ${favorite.status} ${tail(favorite.body)}`);

  const favorites = await request('/api/favorites', { token });
  check('favorites list the title', favorites.body?.total === 1, tail(favorites.body));

  // ---------------------------------------------------------------- lists
  const createdList = await request('/api/lists', {
    method: 'POST',
    token,
    body: { name: 'Weekend', kind: 'custom' },
  });
  check('POST /api/lists is 201', createdList.status === 201, `status ${createdList.status} ${tail(createdList.body)}`);

  const listItem = await request(`/api/lists/${createdList.body?.list?.id}/items`, {
    method: 'POST',
    token,
    body: { mediaType: 'movie', tmdbId: '603', title: 'The Matrix' },
  });
  check('POST list item is 201', listItem.status === 201, `status ${listItem.status} ${tail(listItem.body)}`);

  const fullList = await request(`/api/lists/${createdList.body?.list?.id}`, { token });
  check('the list contains one item', fullList.body?.list?.items?.length === 1, tail(fullList.body));

  // ---------------------------------------------------------------- import
  const imported = await request('/api/import/stremio?dryRun=true', {
    method: 'POST',
    token,
    body: {
      library: {
        metas: [{ _id: 'tt0903747', type: 'series', name: 'Breaking Bad', year: 2008 }],
      },
    },
  });
  check('dry-run import is 200', imported.status === 200, `status ${imported.status} ${tail(imported.body)}`);
  check('the counter reports one item', imported.body?.import?.itemsAdded === 1, tail(imported.body));
  check('the dry run wrote nothing', imported.body?.import?.jobId === null, tail(imported.body));

  const jobs = await request('/api/import/jobs', { token });
  check('dry runs are not recorded as jobs', jobs.body?.jobs?.length === 0, tail(jobs.body));

  // ---------------------------------------------------------------- tokens
  const refreshed = await request('/api/auth/refresh', {
    method: 'POST',
    body: { refreshToken: session.refreshToken },
  });
  check('POST /api/auth/refresh is 200', refreshed.status === 200, `status ${refreshed.status} ${tail(refreshed.body)}`);
  const refreshedToken = refreshed.body?.accessToken;
  check('refresh issues a new access token', typeof refreshedToken === 'string' && refreshedToken !== token);

  const withRefreshed = await request('/api/libraries', { token: refreshedToken });
  check('the refreshed token works', withRefreshed.status === 200, `status ${withRefreshed.status}`);

  const sessions = await request('/api/auth/sessions', { token: refreshedToken });
  check('the session list includes this one', sessions.body?.sessions?.some((row) => row.current === true), tail(sessions.body));

  // ---------------------------------------------------------------- logout
  const logout = await request('/api/auth/logout', { method: 'POST', token: refreshedToken, body: {} });
  check('POST /api/auth/logout is 204', logout.status === 204, `status ${logout.status} ${tail(logout.body)}`);

  const afterLogout = await request('/api/libraries', { token: refreshedToken });
  check('a revoked session is rejected', afterLogout.status === 401, `status ${afterLogout.status}`);
  // logout revokes the presented token's jti *and* the session, so the jti
  // check fires first.
  check(
    'the rejection names the reason',
    afterLogout.body?.error?.details?.code === 'token_revoked',
    tail(afterLogout.body),
  );

  const staleToken = await request('/api/libraries', { token });
  check('the previous access token is revoked too', staleToken.status === 401, `status ${staleToken.status}`);
} catch (error) {
  console.error(`e2e: ${error instanceof Error ? error.message : error}`);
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
  console.error(`\ne2e: ${failures.length} check(s) failed`);
  if (log.trim()) console.error(`--- server log ---\n${log.trim()}`);
  process.exit(1);
}

console.log('\ne2e: all checks passed');
