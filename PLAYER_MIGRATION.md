# Nemesis Player → Nemesis Server migration instructions

Audience: an AI coding agent (or developer) working **inside the Nemesis Player
repository** (the Android TV/tablet app, `gr.fletouris.stremiooffline`, a
Stremio fork). The Nemesis *server* already exists and is complete for this
migration. Your job is only the player side. Do not modify server code from
this document — if an endpoint/shape seems missing, stop and report the gap
instead of inventing behaviour.

Server source of truth: `openapi.yaml` in the server repo root is the exact
API contract. Copy it into the player repo (e.g. `docs/nemesis-openapi.yaml`)
for reference and follow it over this document where they differ.

---

## 0. Goal and non-goals

**Goal:** the player stops using the Stremio account/cloud for identity,
library sync, watch history, settings and notifications, and uses a
self-hosted **Nemesis Server** (Home Assistant add-on or standalone Node)
instead. Catalogue browsing, meta pages and streams keep working exactly as
today.

**Non-goals (do not attempt):**

- No playback engine, UI screens, or deep-link (`stremioffline://`) changes
  unless a step below explicitly says so.
- No addon/stream/subtitle protocol changes. Addons stay configured in the
  player; addon URLs may contain secrets (debrid keys) and must **never** be
  sent to the Nemesis server.
- No Stremio-cloud write-back. The Nemesis API is one-way authoritative for
  owned data; nothing round-trips to Stremio except catalogue/meta/stream
  reads (Cinemeta + addons), which stay as-is.
- No Google sign-in in the player. Google auth was removed from the server.
  Authentication is device pairing (below) — the approver signs in via
  Home Assistant ingress or a dev session on the `/device` page.

---

## 1. Phase 0 — exploration (do this first, report before coding)

In the player repo, find and document (file paths + line references):

1. **Core transport creation** — where the Stremio core (wasm/`stremio-core-web`
   or native bridge) is instantiated and its transport implemented. Search for:
   `api.strem.io`, `datastoreGet`, `datastorePut`, `addonCollectionGet`,
   `loginWithToken`, `getUser`, `saveUser`, `createTransport`, `CoreTransport`.
2. **Account/login flow** — where Stremio login state comes from, how
   `authKey` is stored, and whether the app can run in anonymous/local mode.
3. **Library sync path** — where `libraryItem` documents are produced/consumed
   (core local storage, AsyncStorage, Room/DataStore).
4. **Playback reporting** — where `timeOffset` / `timesWatched` / watched
   bitfield updates are dispatched during playback and on pause/end.
5. **Episode watched UI** — where episode ticks/resume bars read libraryItem
   state (bitfield decode in core). This determines whether the transport
   shim (recommended below) keeps the UI untouched.
6. **Settings storage** — where Stremio user settings (`getUser/saveUser`
   payload) are consumed (language, autoplay, streaming server URL, etc.).
7. **Addon storage** — where installed addon descriptors are kept today.

Deliverable of Phase 0: a short map (`PLAYER_MIGRATION_FINDINGS.md`) with the
transport interface shape in *this* fork's core version. The exact core API
method names/signatures vary by core version — trust the code you find, not
the names in this document. **Do not start coding the shim until the transport
intercept points are identified.**

---

## 2. Architecture decision: transport shim (primary strategy)

Keep the player UI, stremio-core, Cinemeta meta/catalog and addon streaming
completely unchanged. Replace only what the core transport talks to for
**account-owned data**:

```
Player UI ──► stremio-core (unchanged) ──► Transport ─┬─► Nemesis Server API (owned data)
                                                      └─► Original Stremio transport (meta/catalog/stream/subtitles)
```

The transport intercepts the core methods listed in §4 and delegates
*everything else* untouched to the original transport. Core keeps rendering
library, continue-watching, episode ticks and resume positions from its
local library model — the shim translates Nemesis state into Stremio
`libraryItem` documents on read, and translates core mutations back into
Nemesis calls on write (§5). This avoids rewriting any UI or core models.

Fallback if the fork's transport cannot be intercepted: a JS-layer mirroring
service that reads the core's local library model, diffs it, pushes to
Nemesis, and writes Nemesis state back into local storage. Accept the
loop/echo risks explicitly (echo suppression via snapshot comparison) and
stop if core refuses local writes without an account. Prefer the shim.

---

## 3. Server connection, discovery and endpoint selection

### 3.1 Server URL configuration

- Add a persistent **server profile list** in app settings: 
  `{ instanceId?: string, baseUrls: string[], tokens per instance+profile }`.
- Setup screen offers: (a) discovered servers (below), (b) manual URL entry,
  (c) paste from HA: the Nemesis add-on's derived public URL
  `https://<instance>.ui.nabu.casa/api/hassio_ingress/<token>`.
- Base URL may include a path prefix (ingress). Join paths as
  `<base>/api/...` with exactly one slash — never assume the host root.

### 3.2 Discovery

- Browse `_home-assistant._tcp` mDNS for the HA instance (standard), and
  `_nemesis._tcp` if present (future add-on advertisement). A discovered HA
  instance alone is **not** enough to reach the add-on (ingress token is
  per-install); treat discovery as a hint for manual entry, not magic.
- QR pairing (TV screen) is the primary zero-typing path — see §4.1.

### 3.3 Endpoint selection when travelling (multi-base per instance)

- Key everything by **`instanceId`** from `GET /api` (`{name, version, instanceId, config, endpoints}`),
  never by URL. The same tokens work on every base URL of the same instance.
- On launch/connect: try last-good base → LAN direct (`http://<ha-lan>:8787`)
  → Nabu Casa HTTPS ingress base → manually added bases. Race with short
  timeouts (2–3 s), pick the first that answers `GET /health` and validates
  the stored session via `GET /api/auth/me`.
- Android cleartext: ship a `networkSecurityConfig` permitting cleartext to
  private/LAN addresses, or prefer the HTTPS ingress base. Do not globally
  disable cleartext protections beyond private ranges.

---

## 4. Authentication and sessions

### 4.1 TV/tablet onboarding: device pairing (primary)

1. User picks/enters a server base URL (above).
2. App calls `POST /api/auth/device/start` `{deviceName, platform}`
   (e.g. deviceName `Living room TV`, platform `androidtv`/`android`).
   → `201 {deviceCode, userCode ("ABCD-1234"), verificationUri, verificationUriComplete, interval, expiresIn, expiresAt}`
3. TV shows a **QR code encoding `verificationUriComplete`** (generate with
   the ZXing/ML Kit stack already typical for Stremio forks) plus the
   `userCode` as text fallback and the expiry countdown.
4. Phone/tablet scans QR → browser opens `/device` on the server (HA ingress
   if via Nabu Casa, where the approver is already HA-signed-in) → approver
   confirms profile → taps **Approve this device**.
5. App polls `POST /api/auth/device/token {deviceCode}` every `interval`s:
   `202 {status:"pending", interval}` until approved, then `200` tokens
   (exactly once; second poll → `409`).
6. Tablet alternative: same flow with the approval page opened in a Custom
   Tab; poll continues in background; optionally deep-link back via
   `stremioffline://paired` when a poll succeeds. No in-app password entry.

### 4.2 Token storage and lifecycle

- Store `{instanceId, profileId, accessToken, refreshToken}` per
  (instance, profile) in Android Keystore-backed storage. Never log tokens.
- Access tokens: 15 min (`expiresIn`). Refresh proactively at ~80% TTL and
  on any `401`, single-flight (one refresh at a time, queued requests retry).
  `POST /api/auth/refresh {refreshToken}` **rotates**: always persist the
  returned `refreshToken` + `refreshExpiresIn` (device-paired sessions: 180 days;
  keep that value per session — do not assume 30 days).
- Error handling by `error.details.code`: `token_expired` → refresh once;
  `invalid_grant` → session dead, return to pairing; `session_revoked` /
  `token_revoked` → re-pair. Show a friendly "session expired, please pair
  again" state rather than raw errors.
- Logout: `POST /api/auth/logout` then clear stored tokens for that
  instance+profile.
- Rate limits: all auth endpoints are rate-limited (429
  `too_many_requests` with `Retry-After`); back off on 429 instead of
  hammering poll/refresh.

### 4.3 Profiles

- After login: `GET /api/auth/me` → `{profile, email, role, session, expiresAt}`;
  `GET /api/profiles` → accessible profiles `{id, name, avatar, isDefault, ...}`.
- Profile picker only where the fork needs it: switching profile means a
  **new login/pairing bound to that profile** (the token carries `pid`).
  For pairing, the bound profile is whichever profile the approver was
  signed into on `/device` — show that profile name on the TV success screen
  by re-fetching `/auth/me`.
- Renaming/avatar/deleting profiles and invites are console features; the
  player only needs list + display (avatar URL may be null).

---

## 5. Transport shim mapping (core ↔ Nemesis)

Intercept only these core transport methods; delegate everything else
(meta, catalog, stream, subtitles, addon manifests) to the original transport.

> Method names below are the Stremio core API names as of recent core
> versions. Confirm against the fork's transport interface found in Phase 0
> and map by *semantics*, not by exact string.

### 5.1 Identity: `login` / `loginWithToken` / `logout` / `getUser` / `saveUser`

- `login` / `loginWithToken`: do **not** contact Stremio. If a Nemesis
  session exists for the selected server, synthesize a Stremio-shaped user
  from `GET /api/auth/me` + `GET /api/profiles` (fields the fork's core User
  model actually reads — check Phase 0; typically `_id` = profile id,
  `email`, `name`/`avatar`, `settings` defaults). If no Nemesis session
  exists, return an anonymous-profile result so core starts in local mode
  (the app's own pairing UI in §4 drives real sign-in; do not show Stremio's
  login screens).
- `logout`: `POST /api/auth/logout` (best effort), clear tokens, return
  anonymous user.
- `getUser`: `GET /api/settings` → return `settings.stremio_user` verbatim if
  present (saved by `saveUser`, below); otherwise synthesize from `/auth/me`
  as above.
- `saveUser(user)`: `PUT /api/settings {settings: {...existing, stremio_user: user}}`
  (read-modify-write via GET first if needed; settings cap 64 KiB — if the
  core user object ever exceeds it, store only the fields core actually
  reads back). Debounce: core may save frequently.

### 5.2 Read path: `datastoreGet(collection="libraryItem", all=true)`

Build Stremio `libraryItem[]` from Nemesis (cache per instance+profile;
refresh on app foreground, after mutations, and on SSE `change` if §7 is in):

1. `GET /api/libraries` → pick the default library (`isDefault`, else first).
2. Page through `GET /api/libraries/:id/items?limit=200&offset=…`
   (include `includeHidden=true` only if the fork filters hidden itself;
   otherwise default). Loop until `hasMore` is false. Do **not** pass
   `includeRemoved=true`.
3. History overlays (batch, not per-item):
   - `GET /api/history?mediaType=series&watched=true&limit=200` paged →
     every latest-per-target watched episode (season/episode non-null).
     Call this the **watched set**.
   - `GET /api/history/continue-watching?limit=100` → progress targets
     (`playheadSeconds`, `durationSeconds`, `progress`, `lastWatchedAt`).
   - Per-item detail (only for items in the visible library, lazily or
     batched): `GET /api/history/:mediaType/:tmdbId` gives targets + raw
     events when exact per-episode timestamps/counts are needed.
4. For each Nemesis item synthesize a Stremio libraryItem:
   `_id` = IMDb id (`externalIds.imdb || (tmdbId starts with "tt" ? tmdbId : null)`);
   **skip items with no IMDb id on read** (pure TMDB-keyed items cannot be
   represented in core's model — log/count them; see §5.4) —
   Actually: if `externalIds.tmdb` exists but no IMDb id, still emit with
   `_id = tmdbId` only if the fork's UI tolerates non-tt ids end-to-end
   (meta/stream lookups will fail for it). Prefer skip + count.
   Fields: `type` = `movie|series`, `name` = title, `poster`, `background`,
   `logo` (none stored — omit), `year`/`releaseInfo` = year,
   `genres`, `runtime` = `"<runtimeMinutes> min"` for movies,
   `_ctime` = `addedAt`, `_mtime` = `updatedAt`, `removed: false`, `temp: false`.
   `state` per §5.3.
5. **Temp items for continue-watching:** for continue-watching targets not
   in the library, synthesize `temp: true` items (minimal meta fields;
   fetch title/poster via the delegated meta transport by IMDb id if
   available, else title = tmdbId). Cap at the continue-watching limit.
   Core surfaces temp items in its continue-watching board — this preserves
   the existing UI behaviour without creating Nemesis library items.

### 5.3 `state` translation (the critical part)

Stremio libraryItem `state` fields ↔ Nemesis (per item, from history targets):

| Stremio state | Source |
|---|---|
| `watched` (bitfield string) | Encode from the watched set (§5.3.1) |
| `video_id` | `<imdb>:<season>:<episode>` of the latest target (by `lastWatchedAt`) with season/episode; else `""` |
| `season` / `episode` | That latest target's season/episode; else `0`/`0` |
| `timeOffset` (ms) | Latest target `playheadSeconds * 1000` (0 if none) |
| `duration` (ms) | Latest target `durationSeconds * 1000`; else episode runtime from meta if handy; else `0` |
| `lastWatched` | Latest target `lastWatchedAt` or item `state.lastWatchedAt`; else `null` |
| `timesWatched` | Movies: count of watched/finish events for the whole-title target (from mediaHistory events). Series: count of watched episode targets (approximation of core semantics; verify against fork expectations in Phase 0) |
| `flaggedWatched` | `1` if whole-title target is watched (movies), else `0` |
| `timeWatched` / `overallTimeWatched` | Sum of `durationSeconds` (or playhead at finish) over watched/finish events × 1000 — approximation is fine; core only displays progress from `timeOffset` |
| `noNotif` | Item `state.noNotif` |
| `temp` / `removed` | As §5.2 steps 4–5 |

#### 5.3.1 Watched-bitfield encode (series only)

Format (stremio-core `WatchedField`): `{anchorVideoId}:{anchorLength}:{base64(zlib(bytes))}`,
bits LSB-first (`bit i = byte[i>>3] & (1 << (i&7))`), indexed over the
series' ordered video list (season/episode ascending, season 0 specials first).

- Get ordered video ids from Cinemeta batch:
  `GET https://v3-cinemeta.strem.io/catalog/series/video-ids/imdbIds=<tt1>,<tt2>,…`
  (≤100 ids per request; response `{metasDetailed:[{id, videos:[videoId,...]}]}`).
  Cache per series for the session. Sort by parsed `(season, episode)` from
  the right of `tt…:S:E` to be safe against endpoint ordering changes.
- Watched indexes = positions in that list whose `(season,episode)` ∈ watched set.
- If empty → `state.watched = ""`.
- Else `anchorLength = maxIndex+1`, `anchorVideoId = videoIds[maxIndex]`,
  bytes = `ceil(anchorLength/8)` zero bytes with watched bits set,
  `packed = base64(zlib.deflate(bytes))` (LE string; if the fork uses
  `pako`, use `pako.deflate`; do not hand-roll zlib),
  field = `` `${anchorVideoId}:${anchorLength}:${packed}` ``.

Decode (needed in §5.4 diffing) is the inverse plus anchor realignment:
pop last two `:`-separated components from the right (packed, length),
anchor = the rest joined by `:`; if anchor not in current video list, try
matching by parsed `(season,episode)` from the right; `offset = anchorLength - anchorIndex - 1`;
bit for current index `i` is bit `i+offset` of the inflated bytes (bounds-checked).

### 5.4 Write path: `datastorePut(collection="libraryItem", changes)`

Core calls this with changed documents during playback and user actions.
Maintain a persisted **last-synced snapshot** (by `_id` → last translated
document JSON) in app storage. On each Put:

1. For each changed doc, diff against snapshot:
   - **`removed: true` and `temp` false:** `DELETE /api/library/items/:itemId`
     (resolve Nemesis item id from snapshot index `_id(tt) → item.id`).
     If the item isn't in a Nemesis library, no-op.
   - **`temp: true`:** never create Nemesis items. Only process state diffs
     below (progress/watched events). Temp removals are no-ops.
   - **Otherwise upsert:** `POST /api/libraries/:defaultId/items` with
     `{mediaType: type, tmdbId: _id, title: name, year, poster, background,
       overview: description, runtimeMinutes: parseRuntime(runtime),
       genres, externalIds: {imdb: _id-if-tt}}`.
     (POST is upsert by mediaType+tmdbId server-side.)
   - **Watched bitfield diff:** decode old (snapshot) and new bitfields
     against the Cinemeta video list (§5.3.1 decode). Newly set bits →
     `POST /api/viewing/events {mediaType:"series", tmdbId:<nemesis id>, season, episode, eventType:"watched", occurredAt: state.lastWatched || now, source:"player"}`.
     Newly cleared bits → same with `eventType:"unwatched"`.
     If decode is impossible (no video list), fall back to: if new bitfield
     non-empty and old empty, emit one watched event for `state.video_id`'s
     episode; log a warning.
   - **Progress diff:** if `video_id`/`timeOffset`/`duration` changed and
     order-of-magnitude ≥ 5 s since last sent progress for that target
     (coalesce with a trailing timer; flush on pause/end/app-hide):
     position ≥ 95% of duration → `eventType:"watched"` with
     `positionSeconds = durationSeconds`; else `eventType:"progress"`.
     Include `occurredAt` from `state.lastWatched` when present.
     Whole-title movie progress: mediaType `movie`, no season/episode.
   - **`timesWatched` increase (movie):** emit `watched` for the new count
     delta (cap delta at 5 per Put to avoid floods).
   - **`noNotif` change:** `PATCH /api/library/items/:id/state {noNotif}`.
2. Only after all calls for a doc succeed, update its snapshot. On any
   failure keep the old snapshot for that doc (next Put retries the diff)
   and surface a non-blocking sync error state in diagnostics.
3. **Do not double-report:** pick this diffing path *or* explicit session
   events (§6), not both for the same playback. Default: diffing only.
   Explicit sessions are Phase 2 polish.

`datastoreMeta` (if the fork's core calls it): answer from the snapshot
(`[{max _id/_mtime}]` shape the fork expects — check in Phase 0) or delegate
to `datastoreGet` logic minimally. If unused, delegate unchanged.

### 5.5 Addons: `addonCollectionGet` / `addonCollectionPut` / `getAddons`

- Persist the addon list **locally only** (existing app storage). Get returns
  the local list; Put replaces it locally. Never send addon URLs to Nemesis.
- One-time migration: if the user still has a Stremio session at cutover,
  read the collection once via the delegated original transport and copy it
  into local storage, then never call Stremio for it again.
- Manifest fetches by the core/player continue through the delegated
  transport (addon servers directly), untouched.

### 5.6 Everything else

Delegate verbatim to the original transport: `meta`, `catalog`,
`stream`, `subtitles`, `addon` manifest/descriptor fetches, `search`
(catalog search), and any method not listed above. **Do not** route these
through Nemesis — the server has no catalog/stream endpoints by design.

---

## 6. Direct Nemesis API usage (outside the transport)

Use the typed client for features the core doesn't model. Base client rules:
send `Authorization: Bearer <accessToken>`, refresh-on-401 once (single-flight),
429 → honour `Retry-After`, all errors are `{error:{code,message,details?},requestId}`.

| Feature | Endpoint | Notes |
|---|---|---|
| Session | `POST /api/auth/refresh {refreshToken}` | Rotation: always store the new refresh token |
| Me/profiles | `GET /api/auth/me`, `GET /api/profiles` | Profile picker; avatar may be null |
| Continue watching dismiss | `POST /api/library/dismissals {mediaType, tmdbId, season, episode, dismissed:true}` | Works for non-library targets; library items also support `POST /api/library/items/:id/dismiss` |
| Mark watched (manual) | `POST /api/library/items/:id/watched {watched, season?, episode?}` | Requires the item; for non-library targets use viewing events instead |
| Viewing sessions (optional P2) | `POST /api/viewing/sessions`, `POST /api/viewing/sessions/:id/end` | Only if not using transport-diff progress (§5.4) |
| Raw events (optional P2) | `POST /api/viewing/events` | See §5.4 diffing as primary path |
| Ratings | `PUT /api/ratings {mediaType,tmdbId,season?,episode?,rating}`, `GET /api/ratings`, `GET /api/ratings/:mediaType/:tmdbId?season&episode`, `DELETE …` | 0.5–10, server rounds to 0.5 |
| Favorites | `PUT/GET/DELETE /api/favorites…` | Title-level only |
| Lists | `GET /api/lists` (system Watchlist first), `POST /api/lists`, `POST /api/lists/:id/items`, `PATCH …/items/:mediaType/:tmdbId` (note/position), `DELETE …/items/…` | Decide explicitly whether "add to library" also adds to Watchlist |
| Settings | `GET/PUT/PATCH /api/settings` | Whole-doc replace vs shallow merge (`null` deletes key); 64 KiB cap |
| Notifications | `GET /api/notifications?unread=true`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all` | Generation happens server-side on read |
| Calendar | `GET /api/calendar?days=30` (JSON) | In-app "coming up"; ICS/subscription URL is a console feature, ignore in player |
| Realtime (P2) | `GET /api/events` (SSE, Bearer header) | `ready`/`change`/`heartbeat` events; refetch current views debounced on `change` |
| TMDB enrichment (optional) | `GET /api/metadata/:mediaType/:tmdbId`, `GET /api/metadata/series/:tmdbId/seasons/:season`, `GET /api/metadata/search` | Only when server reports `metadata:"configured"` via `GET /api` config; tolerate 503/404 silently |
| Export | `GET /api/export` | Backup/diagnostics only; not needed for normal sync |

---

## 7. Networking

- Stores bases per server profile; selection algorithm in §3.3.
- LAN direct HTTP needs Android cleartext permission for private addresses
  (`networkSecurityConfig`); HTTPS (Nabu Casa ingress or reverse proxy) needs none.
- The ingress base URL contains a capability token path
  (`/api/hassio_ingress/<token>`) — treat the full URL as a credential:
  store it like a token, never log it, never send it anywhere except the
  user's own HA/Nemesis host.
- Timeouts: connect 3 s for probing, 15 s for API calls; background syncs
  retry with exponential backoff + jitter and respect `Retry-After` on 429.

---

## 8. Existing-install migration (cutover)

1. On first launch after update: if a Stremio account session exists, offer
   one-time migration: pull addon collection locally (§5.5) — library/history
   migration itself is server-side (datastore export import) and already
   done for the reference deployment; do **not** re-upload libraryItems
   through the shim on first sign-in (would duplicate events; items upsert
   is safe, events are not deduped outside imports).
2. Set a `nemesisMigratedForInstance` flag after first successful pull;
   clear the Stremio authKey and stop all Stremio account calls.
3. Keep a "Server" settings screen: current server + profile, endpoint
   status, re-pair, sign out (revokes that device's session), and a
   diagnostics export (log lines only — never tokens).

---

## 9. Implementation phases

- **Phase 1 — pairing + read path:** server profile setup (§3), device
  pairing (§4.1), token storage/refresh, transport shim identity methods
  (§5.1) and `datastoreGet` translation (§5.2–5.3) incl. bitfield encode,
  addon collection local storage. Unchanged: meta/catalog/stream delegation.
- **Phase 2 — write path:** `datastorePut` diffing (§5.4) with progress
  coalescing, snapshot persistence, offline outbox for failed diffs.
- **Phase 3 — owned-data features:** ratings/favorites/lists surfaces if the
  fork's UI has them, settings passthrough verification, notifications +
  calendar list, SSE realtime (refetch-on-change), optional TMDB enrichment.
- **Phase 4 — cutover cleanup:** remove Stremio login UI/account screens
  (keep transport delegation for meta/streams), remove Stremio authKey
  storage, update onboarding copy/help, deep-link handling unchanged.

Do not skip Phase 0. If the fork's core cannot intercept transport methods,
stop and report the finding with the fallback (§2) assessed — do not rewrite
the UI layer as a first resort.

---

## 10. Testing checklist

Unit:
- Bitfield encode/decode round-trip incl. anchor realignment with a
  prepended special (season 0 inserted at head), empty bitfield, and
  anchor-not-found fallback.
- `datastoreGet` translation fixtures: movie watched, movie in-progress,
  series multi-season watched set, series-level-only watched, temp
  continue-watching synthesis, pure-TMDB item (no IMDb id) handling.
- `datastorePut` diffing: new watched bit → exactly one event; cleared bit →
  unwatched; progress coalescing doesn't flood; failed call keeps snapshot.

Integration (against a local Nemesis server, `npm run dev` + dev login or a
paired fixture account):
- Fresh pairing: TV flow end-to-end (start → approve on `/device` → poll → tokens).
- Sign-in → library appears identical to Stremio version (counts, posters,
  continue-watching row, episode ticks on a multi-season show).
- Play an episode partially on device A → continue-watching + resume position
  correct on device B (same profile, second client/fresh pull).
- Finish episode → tick appears, next episode up-next behaviour preserved.
- Mark watched/unwatched from UI → reflects after re-pull.
- Airplane mode: play + mark watched offline → reconnect → events appear once.
- Token expiry: force short access TTL on a test server → seamless refresh;
  revoke session server-side → app prompts re-pair, no crash loop.
- Profile switch + shared profile member sees shared library/history.
- Addon streams still play (delegation untouched); addon list survives restart.

Manual QA: TV remote focus order in new pairing screen, QR scan with phone
camera in daylight, code expiry countdown, oversized-screen text scaling.

---

## 11. Acceptance criteria

- [ ] No `api.strem.io` account calls remain in the shimmed methods (grep the
      transport layer; meta/catalog/stream delegation excluded and documented).
- [ ] Library, continue-watching, episode ticks and resume positions match
      the pre-migration Stremio state for the test account.
- [ ] Playback on the player creates Nemesis history (progress → watched)
      without duplicate events on re-sync.
- [ ] Pairing works TV→phone→tokens with no Google account and no password
      typed on the TV.
- [ ] Offline queue replays once, in order, after reconnect.
- [ ] No Stremio authKey, HA token, or addon secret is ever sent to the
      Nemesis server (verify with a proxy/log capture in test).
- [ ] Stremio login UI/account screens are unreachable in Nemesis mode.

---

## Appendix A — core API surface used by this document

Auth (see §4): `POST /api/auth/refresh`, `POST /api/auth/logout`,
`GET /api/auth/me`, `GET /api/profiles`, `POST /api/auth/device/start`,
`POST /api/auth/device/approve` (approver's browser), `POST /api/auth/device/token`.
Everything else is listed in §6. Full schemas: `openapi.yaml` in the server repo.

## Appendix B — security rules (hard requirements)

1. Refresh tokens only in Keystore-backed storage; never in logs, analytics, or crash reports.
2. Never send Stremio authKeys, HA long-lived tokens, Supervisor tokens, addon URLs with embedded secrets, or debrid credentials to the Nemesis server — its API has no field for them by design.
3. The ingress base URL (contains a capability token) is stored like a credential.
4. Approval screens must show the profile being granted before pairing completes; never auto-approve from a deep link alone (the `/device` page already enforces an explicit tap).
