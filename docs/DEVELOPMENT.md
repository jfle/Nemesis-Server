# AtlasMedia Server: developer guide

Backend for the AtlasMedia media player: shared profiles, libraries, viewing
history, ratings, favorites and lists, plus a one-way import of an existing Stremio library.

Installing and using it: see the [README](../README.md) and [INSTALL.md](../INSTALL.md).

Two runtimes, one codebase:

| Runtime | HTTP | Storage | Entry point |
| --- | --- | --- | --- |
| Node 24+ (Orange Pi, Docker, Fly, VPS) | `@hono/node-server` | SQLite via `node:sqlite` | `src/entries/node.ts` |
| Cloudflare Workers (free tier) | Workers | D1 | `src/entries/worker.ts` |

Everything above the database lives in shared TypeScript. The only storage
abstraction is `Database` in `src/db/types.ts`, which uses positional `?`
parameters so the same SQL runs on SQLite and D1.

## Design rules

- **The native API is authoritative.** Stremio is an import source, never a
  shadow datastore. Nothing round-trips back to Stremio.
- **No third-party credentials are stored.** The server never sees a Home
  Assistant or Google password, and never stores a Stremio auth key. Browser
  identity comes from trusted HA ingress headers (add-on deployments) or the
  local dev login; everything else is its own scoped access/refresh tokens.
- **`viewing_events` is append-only.** It is the single source of truth for
  "what was watched". `BEFORE UPDATE`/`BEFORE DELETE` triggers reject mutation,
  and current watch state is derived from the latest event per target.
- **Profiles are independent of accounts.** One account owns profiles; other
  accounts join through an explicit invite, never implicitly.

## Quick start (Node)

```bash
npm install
cp .env.example .env          # fill in TOKEN_SECRET
npm run dev                   # http://localhost:8787
```

The npm scripts load `.env` automatically (`--env-file-if-exists=.env`), so no
shell exports or dotenv package are needed. Variables already set in the
environment win over the file.

For a throwaway local instance without TMDB credentials:

```bash
NEMESIS_ALLOW_INSECURE_CONFIG=1 npm run dev
```

Migrations in `migrations/` are applied automatically on boot and recorded in
`schema_migrations`. The default database file is `./data/nemesis.db`
(override with `NEMESIS_DB_PATH`).

Other scripts:

```bash
npm run typecheck      # tsc --noEmit
npm test               # node:test, in-memory SQLite
npm run build          # tsc -p tsconfig.build.json -> dist/
npm start              # run the built server
npm run migrate        # apply migrations without starting the server
npm run smoke          # boot dist/ and exercise the public routes
npm run e2e            # full authenticated flow over real HTTP
npm run dev:token      # mint a session without any account (local only)
npm run backup         # online, consistent SQLite backup
```

## Browser console

The server serves a self-contained console at `/` — one HTML document with
inline CSS and JavaScript, so Node and Workers run the same code and there is no
static-asset pipeline to deploy. It talks to the same JSON API the client uses
and stores its tokens in `localStorage`.

```bash
NEMESIS_ALLOW_INSECURE_CONFIG=1 npm run dev
open http://localhost:8787
```

With insecure mode on, the login page shows a **development login** form: type
any stable account id and the console creates the account, its default profile
and a session. The same form is what `npm run dev:token` does from a terminal.
Without insecure mode the form is not rendered and `POST /api/dev/login`
answers `404`; browser sign-in then happens through Home Assistant ingress
(below), or by pasting an access token from an existing paired session.

When served through **Home Assistant ingress** (the add-on sidebar panel, or
the Nabu Casa remote-UI URL), no AtlasMedia login is needed at all: Supervisor
has already authenticated your HA user and forwards their identity in
`X-Remote-User-*` headers, which the server only trusts from the Supervisor
proxy address (`172.30.32.2`). The console and `/device` silently exchange
that identity for a normal AtlasMedia session (subject `ha:<user-id>`; first
sign-in provisions the account and default profile), so pairing approval is
one tap for anyone already logged into HA, on any device, from anywhere.
Direct-port access never trusts those headers and keeps dev/token
sign-in. The add-on sets `panel_admin: false` so family HA users can use the
panel; AtlasMedia owner/member roles still gate sensitive actions.

The console covers:

- **Library** — poster grid with server-side search, type/watched/genre/year
  filters and sorting, multi-select bulk hide/unhide/mark-watched/remove, and
  the per-title modal (watched, hide, favorite, your whole-title rating,
  notes, TMDB facts/cast when configured, and a season/episode browser whose
  rows show TMDB episode ratings merged with your watched state). Titles can
  be added by TMDB id, or searched when TMDB metadata is configured.
- **History** — 30-day totals, an activity chart, continue-watching with
  dismiss, and the recent-targets table, all read from `viewing_events`.
- **Lists** — the system watchlist plus custom lists, with add, reorder and
  remove.
- **Ratings** — every rating and favorite, with one-click removal.
- **Import** — upload a Stremio datastore JSON export, dry-run or commit, and
  see the counters and warnings of previous jobs.
- **Account** — signed-in identity, profiles (rename, avatar, delete, and
  switch without signing out in insecure mode), sessions with revoke,
  settings sync editor, new-episode notifications, calendar (.ics download
  and subscription URL), full JSON data export, account deletion, and the
  server's redacted config.

Set `NEMESIS_CONSOLE_ENABLED=0` for an API-only deployment; `/` then returns the
JSON service banner. The console has no build step and no dependencies, so it
loads nothing from a CDN and works on an isolated network.

## Export, settings, calendar, notifications and realtime

- `GET /api/export` — full JSON bundle of the active profile (libraries with
  items, history targets + continue-watching, ratings, favorites, lists,
  settings, import jobs; never sessions/tokens). The console's **Export my
  data** button downloads it.
- `GET|PUT|PATCH /api/settings` — one JSON preferences document per profile
  (64 KiB max); PUT replaces, PATCH shallow-merges (`null` deletes a key).
  This is where clients sync UI/player settings across devices.
- `GET /api/calendar?days=30&format=json|ics` — upcoming episode releases
  for library series from TMDB season data (cached; best-effort when TMDB is
  unconfigured). `GET /api/calendar/subscription` returns a scoped,
  one-year subscription URL (HS256 token, read-only, revocable by rotating
  `TOKEN_SECRET`) for external calendar clients (Google/Apple Calendar
  "from URL" subscriptions).
- `GET /api/notifications` — generates new-episode notifications on read
  (episodes aired in the last 14 days, not yet watched, series not muted via
  the item's `noNotif` flag), plus `POST /api/notifications/:id/read` and
  `POST /api/notifications/read-all`.
- `GET /api/events` — Server-Sent Events change feed for the active profile
  (`ready`, then `change` when library/history/lists/settings/notifications
  move). The console subscribes automatically and re-renders on change.
- `DELETE /api/profiles/:profileId` (owner; not your only profile) and
  `DELETE /api/auth/account` (owned profiles cascade, shared memberships and
  all your sessions are removed).

## Testing without a real account

Two local-development paths mint sessions without any external account;
neither changes the server's behaviour.

**`npm run e2e`** builds nothing and needs no credentials: it boots
`dist/entries/node.js` against a throwaway database, mints a session with
`dev-token`, and walks profile → library item → progress → continue-watching →
rating → favorites → list → import → stats → refresh → logout over HTTP. Use it
as the regression check before deploying, and as a template for
`curl` commands.

**`npm run dev:token -- --sub demo-user`** writes a real session into the
database a running server uses and prints a bearer token:

```bash
npm run dev &
TOKEN=$(npm run --silent dev:token -- --sub demo-user --json \
  | node -e 'process.stdin.on("data",d=>console.log(JSON.parse(d).accessToken))')
curl -H "Authorization: Bearer $TOKEN" http://localhost:8787/api/libraries
```

`--silent` matters: without it npm prints its own banner to stdout and the JSON
is no longer parseable.

Inside Docker, run the compiled copy against the container's database:

```bash
docker compose exec nemesis node dist/scripts/dev-token.js --sub demo-user
```

It needs read/write access to the SQLite file and the same `TOKEN_SECRET` as the
server, so it is a local debugging tool, not a remote login path. It creates the
profile on first use and does nothing on Workers (D1 has no file). Revoke a
minted session with `DELETE /api/auth/sessions/:sessionId` or by logging out.

The e2e script exercises the same HTTP surface the client uses, including
device pairing approval with a minted session.

## Authentication

There is no password auth and no external identity provider. AtlasMedia sessions
are minted three ways — identical token format and profile scoping after that:

- **Home Assistant ingress** (add-on deployments): `POST /api/auth/ingress`
  exchanges the HA user Supervisor attached to the ingress session
  (`X-Remote-User-*` headers, trusted only from the Supervisor proxy at
  `172.30.32.2`) for tokens. Subject is `ha:<user-id>`; first sign-in
  provisions the account and a default profile.
- **Device pairing**: `POST /api/auth/device/start|approve|token` (below).
  The approver must already hold a session (ingress or dev login); the TV
  receives a long-lived (180-day) device session.
- **Development login**: `POST /api/dev/login { "sub": "..." }` only when
  `NEMESIS_ALLOW_INSECURE_CONFIG=1` (answers `404` otherwise), plus the
  `dev:token` CLI for local database access. Never enable it on a reachable
  deployment — anyone who can reach it can mint a session.

All paths return `{ accessToken, refreshToken, expiresIn, profile, profiles }`.

- Access tokens are short-lived HMAC JWTs (`ACCESS_TOKEN_TTL_SECONDS`,
  default 15 min). Refresh tokens are opaque and rotated on every use. A
  retried request presenting the previous token while its successor is still
  unused gets that same successor back (idempotent rotation), so a dropped
  response or network retry does not sign the device out; once the successor
  has been used, replaying an older token revokes the whole session. Refresh
  tokens are sealed at rest. Device-paired sessions keep their 180-day refresh
  lifetime across rotations; other sessions use `REFRESH_TOKEN_TTL_DAYS`
  (default 30).
- Send `Authorization: Bearer <accessToken>` on every `/api/*` request.
- The profile a request acts on comes from the token (`pid` claim), never from
  a client-supplied id. A new session starts on the account's most recently
  used accessible profile (or the default profile it just provisioned).

### TV / device pairing

For devices without a keyboard, a three-step device-code flow:

```
POST /api/auth/device/start   { "deviceName": "Living room TV", "platform": "androidtv" }
  -> 201 { deviceCode, userCode, verificationUri, expiresIn, interval }

# user approves on a phone/browser while signed in:
POST /api/auth/device/approve { "userCode": "ABCD-1234" }

# device polls until approved:
POST /api/auth/device/token   { "deviceCode": "..." }
  -> 202 { status: "pending", interval }  until approved, then tokens
```

Poll no faster than the returned `interval`; the code expires after
`DEVICE_CODE_TTL_SECONDS` (default 10 min).

`verificationUri` points at the built-in approval page, `GET /device`
(served even when the console is disabled). Opening it — including
`verificationUriComplete`, which prefills `?code=` — never approves by
itself: a signed-in user must confirm the on-screen code and press
**Approve this device**. The page reuses the console's session storage;
locally it also offers the development login when
`NEMESIS_ALLOW_INSECURE_CONFIG=1`, otherwise it accepts a pasted access
token (e.g. from the console after signing in through the client).

## API

Full request/response schemas are in [`openapi.yaml`](../openapi.yaml); a live
index of the mounted routes is served at `GET /api`.

```
GET    /health                              liveness + database probe

POST   /api/auth/refresh                    rotate refresh token
POST   /api/auth/logout                     revoke current session
DELETE /api/auth/account                    delete your account footprint
GET    /api/auth/me                         profile, role, session
GET    /api/auth/sessions                    sessions for the active profile
DELETE /api/auth/sessions/:sessionId        revoke one session
GET    /device                              device-pairing approval page (HTML)
POST   /api/auth/device/{start,approve,token}

GET    /api/profiles                        profiles the account can use
POST   /api/profiles                        create a profile
PATCH  /api/profiles/:profileId             rename / change avatar
DELETE /api/profiles/:profileId             delete a profile you own
GET    /api/profiles/:profileId/members     who shares this profile
DELETE /api/profiles/:profileId/members/:subject
POST   /api/profiles/:profileId/invites     mint a join invite
POST   /api/profiles/join                   redeem an invite

GET    /api/libraries                       libraries for the active profile
POST   /api/libraries                       create a library
GET    /api/libraries/:libraryId            library + counts
PATCH  /api/libraries/:libraryId            rename / change kind
DELETE /api/libraries/:libraryId
GET    /api/libraries/:libraryId/items      paged, filterable
POST   /api/libraries/:libraryId/items      add or update an item

GET    /api/library/items/:itemId
PATCH  /api/library/items/:itemId           metadata fields
DELETE /api/library/items/:itemId
PATCH  /api/library/items/:itemId/state     hidden / noNotif / note / sort
POST   /api/library/items/:itemId/watched   mark watched (appends an event)
DELETE /api/library/items/:itemId/watched   mark unwatched (appends an event)
POST   /api/library/items/:itemId/dismiss   hide from continue watching
POST   /api/library/dismissals              bulk dismiss

POST   /api/viewing/sessions                start a playback session
POST   /api/viewing/sessions/:id/end        end it (optionally finished)
POST   /api/viewing/events                  append a raw event
GET    /api/history                         latest event per target, paged
GET    /api/history/continue-watching       in-progress, unfinished
GET    /api/history/stats?days=30           totals, top titles, activity
GET    /api/history/:mediaType/:tmdbId      every target of one title

PUT    /api/ratings                         0.5–10, half-star rounding
GET    /api/ratings
GET    /api/ratings/:mediaType/:tmdbId
DELETE /api/ratings/:mediaType/:tmdbId
PUT    /api/favorites
GET    /api/favorites
GET    /api/favorites/:mediaType/:tmdbId
DELETE /api/favorites/:mediaType/:tmdbId

GET    /api/lists
POST   /api/lists
GET    /api/lists/:listId
PATCH  /api/lists/:listId
DELETE /api/lists/:listId
POST   /api/lists/:listId/items
PATCH  /api/lists/:listId/items/:mediaType/:tmdbId    move / annotate
DELETE /api/lists/:listId/items/:mediaType/:tmdbId

POST   /api/import/stremio?dryRun=true      import a Stremio datastore export
GET    /api/import/jobs                     import history

GET    /api/metadata/status
GET    /api/metadata/search?query=...
GET    /api/metadata/:mediaType/:tmdbId
GET    /api/metadata/series/:tmdbId/seasons/:season

GET|PUT|PATCH /api/settings                 per-profile synced settings document
GET    /api/calendar?days=30&format=json|ics upcoming episode releases
GET    /api/calendar/subscription           scoped ICS subscription URL
GET    /api/notifications                   new-episode notifications (generated on read)
POST   /api/notifications/:id/read | /read-all
GET    /api/export                          full JSON data export (active profile)
GET    /api/events                          SSE change feed for the active profile
```

### Conventions

- All bodies and responses are JSON. Errors use
  `{ "error": { "code", "message", "details"? }, "requestId" }`; the precise
  reason for an auth failure is in `error.details.code`
  (`token_expired`, `invalid_grant`, `session_revoked`, …).
- Paged endpoints take `limit` (1–200) and `offset` and return
  `{ items, total, limit, offset, hasMore }`.
- Series targets carry `season` and `episode`; movies ignore both.
- Timestamps are ISO 8601 UTC strings.

## Viewing history model

Every playback signal is appended to `viewing_events`:

```
media_type  movie | series
tmdb_id     TMDB id, or the imported IMDb id when no TMDB match exists
season/episode  null for movies
event_type  start | progress | pause | resume | stop | finish | watched | unwatched
position_seconds / duration_seconds
occurred_at  when it happened (client clock, also used for imports)
recorded_at  when the server received it
source      player | manual | import | api
```

Watch state is **derived**, never stored: `latest_viewing_events` keeps the
newest event per `(media_type, tmdb_id, season, episode)`, and the library,
history and continue-watching views read from it. Marking an item watched
appends a `watched` event; marking it unwatched appends an `unwatched` event.
Because the table only ever grows, the full rewatch history stays available for
stats and for a future TMDB-style per-episode history.

`continue-watching` additionally requires progress between 2% and 95% inside
`CONTINUE_WATCHING_DAYS` (default 90) and respects the item's `dismissed` flag.

## Stremio import

```bash
curl -X POST 'https://your-host/api/import/stremio?dryRun=true' \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  --data-binary @stremio-export.json
```

Accepts the raw datastore export (`library.metas`, `ratings`, `watched`,
`books`, …). Import is:

- **one-way** — nothing is written back to Stremio;
- **idempotent** — event ids are derived deterministically from
  `(profile, target, event type, position)`, excluding the import timestamp, so
  re-importing the same export does not duplicate history;
- **safe to dry-run** — `?dryRun=true` returns the counts without writing.

Recognised per-item state: `watched`, `timesWatched`, `flaggedWatched`,
`lastWatched`, `duration`, `timeOffset`, `video_id`, plus `watched` map
entries like `tt0903747:1:2`. Unsupported types (`channel`, `tv`, …) are
skipped and counted, as are items whose id, title or year cannot be stored.

#### Watched-episode bitfields

For series, a `datastoreGet` export stores watched episodes as a compressed
bitfield in `state.watched` (`{anchorVideoId}:{anchorLength}:{base64(zlib)}`,
bits LSB-first). The importer decodes it against Cinemeta's ordered episode
list (`GET /catalog/series/video-ids/imdbIds=…`, batch of 100, no credentials;
override with `CINEMETA_BASE_URL`), realigning by the anchor video exactly
like stremio-core does when episodes have been prepended since the bitfield
was written. Each watched episode becomes a `watched` viewing event for that
episode; the currently-playing episode, when there is one, stays a single
`progress` event rather than a duplicate. Malformed fields, missing anchors
and unreachable Cinemeta degrade to importing only the last-played episode,
with a warning — the import itself never fails for this. A dry run still
makes no TMDB calls and writes nothing, but it may fetch the public Cinemeta
lists so its episode counts are the real ones.

### TMDB matching

Stremio keys items by IMDb id (`tt0133093`); the native API keys them by TMDB
id. When TMDB credentials are configured, the import resolves each `tt…` id
through `/find` and stores the item under its TMDB id, with
`externalIds: { imdb, tmdb }`. Ratings, viewing events and episode history are
written against that same id, so an imported title is the same title as one
added through the API — no duplicate library entry, no split history.

- A `tmdb:603` Stremio id is taken as-is; a resolved match's poster, backdrop,
  overview and year fill any gap the export left, while export values win.
- Unresolved or failed lookups keep the Stremio id and add a warning. An import
  never fails because TMDB is unconfigured, rate limited or down.
- Once written, an item's id is stable: a later import that would resolve
  differently updates the existing row instead of creating a second one.
- `?dryRun=true` makes no TMDB calls. `IMPORT_TMDB_LOOKUP_LIMIT` caps live
  lookups per import (default 200; cached answers are free; `0` disables
  matching). Imports report `itemsMatched` and `itemsUnmatched`.

An import that ran before TMDB was configured can be re-run afterwards: the
existing `tt…` row is found and updated, so history and ratings are not lost.

## Rate limiting

Login, token refresh, device pairing and import are protected by an in-process
fixed-window limiter, keyed by client address:

| Route | Default budget (per minute) | Variable |
|---|---|---|
| `POST /api/auth/ingress`, `POST /api/auth/refresh`, `POST /api/auth/device/start` | 10 | `RATE_LIMIT_AUTH_PER_MINUTE` |
| `POST /api/auth/refresh` | 10 | `RATE_LIMIT_AUTH_PER_MINUTE` |
| `POST /api/auth/device/start` | 10 | `RATE_LIMIT_AUTH_PER_MINUTE` |
| `POST /api/auth/device/token` | 120 | `RATE_LIMIT_DEVICE_PER_MINUTE` |
| `POST /api/import/stremio` | 5 | `RATE_LIMIT_IMPORT_PER_MINUTE` |

Rejections are `429 too_many_requests` with `Retry-After` and
`x-ratelimit-remaining` headers. Bucket state is per process (per isolate on
Workers), so this is a guard against runaway clients and credential stuffing,
not a distributed quota; use Cloudflare's rate limiting rules for a strict edge
ceiling. `RATE_LIMIT_DISABLED=1` turns the limiter off.

Client addresses come from `cf-connecting-ip` (set by Cloudflare, not
spoofable). Behind Caddy, nginx or Fly, set `TRUST_PROXY=1` so the first
`X-Forwarded-For` entry is used; otherwise every request shares the proxy's
address and one client can exhaust the budget for everyone.

## Deployment

### Home Assistant add-on

The server also ships as a Home Assistant add-on (source in
[`addons/nemesis/`](../addons/nemesis/)): add this repository in the add-on
store (see [INSTALL.md](../INSTALL.md)) and install **AtlasMedia Server**. It runs on port 8787 (direct LAN access and/or the HA sidebar via
ingress), persists its database and generated token secret in the add-on's
`/data`, and maps the add-on options (`tmdb_read_token`,
`public_base_url`, …) to server configuration. Migrating an existing Node
database: stop the old server, copy its `nemesis.db` to the HA config share
root before first start — the add-on picks `/config/nemesis.db` up as its
seed database. See [`addons/nemesis/README.md`](../addons/nemesis/README.md) for the full guide. Browser
sign-in inside Home Assistant needs no separate account: ingress forwards
your HA identity and the console signs you in automatically.

### Docker on an Orange Pi (recommended for self-hosting)

```bash
cp .env.example .env         # set TOKEN_SECRET, PUBLIC_BASE_URL
docker compose up -d --build
```

`docker-compose.yml` runs the API on `127.0.0.1:8787` with a named volume for
SQLite, plus an optional Caddy container that terminates TLS. Set
`NEMESIS_DOMAIN` in `.env` and point its DNS at the Pi; Caddy fetches the
certificate. Migrations run on container start.

To run without Docker:

```bash
npm ci && npm run build
NODE_ENV=production node dist/entries/node.js
```

### Fly.io

`fly.toml` is included; SQLite lives on the `nemesis_data` volume.

```bash
fly launch --no-deploy --copy-config --name nemesis-server
fly volumes create nemesis_data --size 1 --region fra
fly secrets set TOKEN_SECRET=... TMDB_READ_TOKEN=...
fly deploy
```

Keep this at exactly one machine: SQLite on a volume does not support
horizontal scaling.

### Cloudflare Workers + D1

```bash
npx wrangler d1 create nemesis          # put database_id into wrangler.toml
npx wrangler secret put TOKEN_SECRET
npx wrangler secret put TMDB_READ_TOKEN # optional
npm run db:migrate:remote
npm run deploy:worker
```

The Worker uses D1 exclusively and reuses the same Hono app. A cron trigger
(`17 3 * * *`) calls `services.auth.cleanup()` to expire device codes, sessions
and refresh tokens. Set `PUBLIC_BASE_URL` in `wrangler.toml` to the deployed URL.

### Backups (Node / SQLite)

`VACUUM INTO` produces a compact, checkpointed copy while the server keeps
running, so no downtime is needed:

```bash
npm run backup                        # ./data/backups/nemesis-<timestamp>.db
npm run backup -- --keep 30           # keep 30 copies (default 14)
NEMESIS_BACKUP_DIR=/mnt/usb/nemesis npm run backup
```

Every backup is verified with `PRAGMA integrity_check` before it is kept; a
failed check removes the file and exits non-zero. Restore is deliberately
gated:

```bash
docker compose stop api               # or stop the Node process
npm run restore -- data/backups/nemesis-<timestamp>.db --force
docker compose start api
```

Restore verifies the backup, saves the current database as
`nemesis-pre-restore-<timestamp>.db`, then atomically replaces the file and
clears stale `-wal`/`-shm` files. Cron example (daily 03:20):

```cron
20 3 * * * cd /opt/nemesis-server && /usr/bin/npm run backup -- --keep 30 >> /var/log/nemesis-backup.log 2>&1
```

On Cloudflare Workers the database is D1: use `wrangler d1 export` (or D1's
Time Travel) instead — these scripts only handle local SQLite files.

## Configuration

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `TOKEN_SECRET` | prod | — | HMAC key for access tokens, ≥ 32 chars |
| `PUBLIC_BASE_URL` | prod | `http://localhost:8787` | Base URL for device verification links |
| `NEMESIS_DB_PATH` | no | `./data/nemesis.db` | SQLite file (Node only) |
| `PORT` / `HOST` | no | `8787` / `0.0.0.0` | Listen address (Node only) |
| `ACCESS_TOKEN_TTL_SECONDS` | no | `900` | Access token lifetime |
| `REFRESH_TOKEN_TTL_DAYS` | no | `30` | Session/refresh lifetime |
| `DEVICE_CODE_TTL_SECONDS` | no | `600` | Device-code lifetime |
| `DEVICE_POLL_INTERVAL_SECONDS` | no | `5` | Advertised poll interval |
| `CONTINUE_WATCHING_DAYS` | no | `90` | Look-back window |
| `MAX_BODY_BYTES` | no | `8388608` | JSON body limit |
| `TMDB_READ_TOKEN` | no | — | TMDB v4 token; enables metadata |
| `TMDB_API_KEY` | no | — | TMDB v3 key fallback |
| `TMDB_BASE_URL` | no | `https://api.themoviedb.org/3` | TMDB endpoint |
| `CINEMETA_BASE_URL` | no | `https://v3-cinemeta.strem.io` | Public Cinemeta catalog for decoding Stremio watched bitfields on import |
| `METADATA_CACHE_TTL_SECONDS` | no | `86400` | Metadata cache lifetime |
| `IMPORT_TMDB_LOOKUP_LIMIT` | no | `200` | Live TMDB lookups per import; `0` disables matching |
| `RATE_LIMIT_DISABLED` | no | off | Disable the in-process limiter |
| `RATE_LIMIT_AUTH_PER_MINUTE` | no | `10` | Login/refresh/device-start budget |
| `RATE_LIMIT_DEVICE_PER_MINUTE` | no | `120` | Device-code polling budget |
| `RATE_LIMIT_IMPORT_PER_MINUTE` | no | `5` | Import budget |
| `TRUST_PROXY` | no | off | Trust `X-Forwarded-For` behind a reverse proxy |
| `NEMESIS_CONSOLE_ENABLED` | no | on | Serve the HTML console at `/`; `0` returns the JSON banner |
| `NEMESIS_ALLOW_INSECURE_CONFIG` | no | off | Dev defaults and the console's password-less login; **never** in production |

A missing or short `TOKEN_SECRET` aborts startup unless
insecure mode is explicitly enabled.

## Project layout

```
migrations/0001_init.sql     schema, append-only triggers, latest-event view
src/app.ts                   Hono app: middleware, errors, /health, /api index
src/config.ts                environment loading and redacted logging
src/db/                      Database interface + SQLite and D1 adapters
src/auth/                    subject sign-in (ingress/dev), tokens, device codes
src/library/                 libraries, items, metadata + state
src/history/                 append-only events, history, continue-watching, stats
src/ratings/                 ratings and favorites
src/lists/                   custom lists and ordering
src/import/                  Stremio datastore import
src/metadata/                TMDB client with a persistent cache
src/web/console.ts           the self-contained browser console (HTML/CSS/JS)
src/web/device.ts            the /device pairing approval page (HTML/CSS/JS)
src/entries/                 Node and Worker entry points
src/scripts/migrate.ts       CLI migration runner
tests/                       node:test suites against in-memory SQLite
```

## Notes and limitations

- Ratings and list membership use `season`/`episode` with a `-1` sentinel so
  composite primary keys and `ON CONFLICT` upserts stay plain; `-1` means
  "not applicable" and is normalised to `null` at the API boundary.
- Metadata is optional. Without TMDB credentials, history and the library still
  work; `/api/metadata/*` returns `503 service_unavailable`,
  `/api/metadata/status` reports `enabled: false`, and Stremio items keep their
  IMDb ids.
- `openapi.yaml` is executed as a contract test: CI fails if a documented route
  has no handler or a mounted route is undocumented.
- `node:sqlite` is used unflagged, hence Node `>= 24`. Node 22 needs
  `--experimental-sqlite`.
- The `Database` interface is statement-oriented: each service issues one
  statement at a time. Node/SQLite runs with WAL and a busy timeout; on D1 there
  is no transaction spanning several statements, so services avoid multi-step
  writes whose atomicity matters.
