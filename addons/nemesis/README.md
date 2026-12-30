# AtlasMedia Server (Home Assistant add-on)

Profile, library, viewing-history and ratings server for the
[AtlasMedia player](https://github.com/jfle/Nemesis), with a browser player in
the Home Assistant sidebar (Discover, Search, Library and playback) and an
admin console for profiles, library items and pairing. Runs as a local
Home Assistant add-on — no cloud account needed.

## Install

1. In Home Assistant open **Settings → Add-ons → Add-on Store**, then
   **⋮ → Repositories**, add `https://github.com/jfle/Nemesis-Server`
   and close the dialog.
2. Find **AtlasMedia Server** in the store (refresh the page if it does not
   show yet) and click **Install**. Home Assistant builds the add-on on
   your machine; the first build takes a few minutes on a Raspberry Pi.
3. Press **Start**. No options are required: the add-on generates its
   token secret, finds this host's home network address and points TV
   pairing at its own Home Assistant panel.
4. Open **AtlasMedia** in the Home Assistant sidebar. The first visit
   creates your AtlasMedia account and default profile from your Home
   Assistant user.
5. Install the AtlasMedia player APK on the TV (see the player's
   [releases](https://github.com/jfle/Nemesis/releases/latest)), open
   **Settings → AtlasMedia Server & stream source**, enter this Home Assistant host's address
   (for example `192.168.1.10`, port 8787 is added for you) and pair:
   scan the QR code with a phone signed in to Home Assistant, or open the
   **AtlasMedia** panel, which lists the waiting TV, and approve it.

Updates appear in the Add-on Store like any other add-on. Your
database and token secret live in the add-on's `/data` and are kept.

## Configuration

| Option | Purpose |
| --- | --- |
| `tmdb_read_token` | TMDB API read token for movie/TV metadata lookups in the player, console and library. Needed for Discover and Search. |
| `aiostreams_url` | Your AIOStreams manifest link, the same one you add to the AtlasMedia player. The browser player streams through it. Optional: without it you can browse but not play in the browser. |
| `deepseek_api_key` | Optional. One DeepSeek API key for subtitle translation, used by the browser player and every paired AtlasMedia player. No device needs its own key: the key stays on the server and every client translates through it. |
| `translation_providers` | Optional. Ordered JSON array of translation providers, for example `[{"id":"openai","key":"sk-…"},{"id":"deepseek","key":"sk-…"}]` or `[{"id":"opencode-go","key":"oc_sk_…"}]` for an OpenCode Go subscription (default model `deepseek-v4.1-flash`; add `"model":"glm-5.3-flash"` to pick another Go model). Fixes the providers and their order for every profile. Leave empty to use `deepseek_api_key` and any providers already saved for a profile. |
| `token_secret` | Secret (≥ 32 characters) signing auth tokens. **Leave empty** and the add-on auto-generates one on first start and persists it to `/data/token_secret` (mode `0600`), so sessions survive restarts. If you set your own, keep it secret — changing it later invalidates every existing login. |
| `public_base_url` | Base URL for calendar subscriptions and the fallback `/device` page. Leave empty (recommended): the add-on uses `nabu_casa_url` + its ingress path when set, otherwise this host's home network address on port 8787. |
| `nabu_casa_url` | Leave empty (recommended): the add-on asks Home Assistant Cloud for its remote address itself. Otherwise your Home Assistant Cloud remote-UI origin, e.g. `https://your-instance.ui.nabu.casa` (Settings → Home Assistant Cloud → Remote UI). Used to derive the public URL when `public_base_url` is empty, so pairing QR codes work from any network. |
| `pairing_url` | Optional. The page a TV's pairing QR code opens. Leave empty: it opens this add-on's Home Assistant panel (through Nabu Casa when set, otherwise on the home network), which signs the phone in and lists the waiting TV. |
| `allow_insecure_config` | Start even when recommended settings are missing. For local testing only. |
| `console_enabled` | Serve the browser player at `/` (the sidebar panel) and the admin console at `/console`. Turn off to expose only the API. |
| `public_host` | DynDNS name or static public IP for remote access. Empty (default) keeps AtlasMedia on the home network. |
| `public_port` | External port players use from outside; your router forwards it to Home Assistant's port `8788`. Default `8788`. |
| `ssl_certfile` / `ssl_keyfile` | Certificate and key in `/ssl` (Let's Encrypt / DuckDNS add-ons write `fullchain.pem` / `privkey.pem`). If they are missing, a self-signed certificate is generated once in `/data/tls` and players pin it. |
| `cast_devices` | Optional. Comma-separated Google Cast device IPs (or `Name=IP[:port]`) when automatic discovery cannot reach them, e.g. on another VLAN. Leave empty to discover devices on the home network automatically. |

Defaults on first start: port `8787`, database at
`/data/nemesis.db` inside the add-on's persistent storage.

## Accessing it

- **Direct:** `http://<homeassistant-ip>:8787` — this is also the
  URL the AtlasMedia player / TV pairing flow uses (`public_base_url`).
- **Home Assistant sidebar:** the *AtlasMedia* panel appears in the
  sidebar after install (Ingress) and signs you in automatically.
  Pairing links and QR codes use the public base URL: with
  `nabu_casa_url` set (recommended) they route through Nabu Casa and
  work from any network; without it they use the LAN URL.
- **Browser sign-in via ingress:** when opened through the sidebar
  (or the Nabu Casa remote UI), the console and `/device` page sign
  you in automatically as your Home Assistant user — Supervisor has
  already authenticated you and forwards your identity in trusted
  headers (only accepted from the Supervisor proxy at `172.30.32.2`).
  First ingress sign-in creates a profile of your own with an empty
  library and watch history. The first profile on the server is the
  master: TVs and tablets are linked to it by default, whoever approves
  them, unless the approver chooses their own library. The panel is visible to all HA users (`panel_admin: false`);
  AtlasMedia owner/member roles still gate sensitive actions. Direct-port
  access keeps the normal dev/token sign-in.

### Subtitle translation (AI)

Every client translates through the server. Providers and their order are
stored on the server: set `translation_providers` in the add-on options to fix
them for every profile. The web player and AtlasMedia Player never show
provider settings or receive API keys; they only choose when to translate and
ask the server for the lines.

`deepseek_api_key` remains a shortcut for a single DeepSeek provider; it is
used first, followed by any providers a profile adds.

An **OpenCode Go** subscription can be used instead, with a personal API key
from the OpenCode Console (`API keys` → Create API key):

```json
[{"id":"opencode-go","key":"oc_sk_...","model":"deepseek-v4.1-flash"}]
```

The `model` field is optional (default `deepseek-v4.1-flash`). The server calls
the Go-only gateway `https://opencode.ai/inference/go/openai/v1` with the
client headers OpenCode Go expects, so requests use the Go allowance.

## Remote access (DynDNS or static public IP)

1. Set `public_host` to your DynDNS name or static public IP and
   restart the add-on. The log shows `remote access: HTTPS on port 8788`.
2. On your router, forward TCP `public_port` (default 8788) to the
   Home Assistant machine's port `8788`.
3. Players paired on the home network receive the remote address with
   their tokens (already-paired players on their next token refresh)
   and switch to it automatically when the home address is unreachable.

The remote port is HTTPS only and stricter than the home port: no
development sign-in, no browser console, no Home Assistant ingress
sign-in, a per-address request limit, and an address that keeps failing
sign-in is refused for a minute. Pairing new devices still happens on
the home network or through the Home Assistant panel.

With a Let's Encrypt or DuckDNS certificate in `/ssl`, players validate
it normally and renewals are picked up without a restart. Without one,
the add-on creates a self-signed certificate once and keeps it; players
accept only that exact certificate (its fingerprint comes with pairing).

A watchdog polls `http://[HOST]:8787/health` and restarts the
add-on if it stops answering.

## Migrating an existing (Windows) database

Option A — seed file (before first start):

1. Stop the old server.
2. Copy your existing `data/nemesis.db` to the root of the Home
   Assistant *config* share as `nemesis.db`
   (`/config/nemesis.db` inside the add-on).
3. Start the add-on for the first time. If `/data/nemesis.db`
   does not exist yet, the add-on copies the seed file into its
   persistent `/data` and logs `Seeded database: ...`. Later
   starts never overwrite `/data/nemesis.db`.

Option B — fresh start + import: start the add-on with a new empty
database, open the console, and use **Import** to load your data.

## Backups

- Home Assistant add-on backups include the add-on's `/data`
  volume (database + `token_secret`), so a normal HA backup taken
  with this add-on selected covers everything. Keep `token_secret`
  backed up together with the database if you generated it
  automatically — restoring one without the other invalidates
  sessions.
- Manual/local copy inside the container:
  `npm run backup` (writes a timestamped copy next to the DB).

## Updating

Home Assistant offers new versions in the Add-on Store. Your `/data`
(database and `token_secret`) is preserved across updates and
rebuilds; only the image contents change.

## Troubleshooting

- **Logs:** open the add-on page in Home Assistant and check the
  log pane at the bottom after pressing Start.
- **No sign-in prompt over the direct port:** by design — browser
  sign-in happens through Home Assistant ingress (sidebar panel),
  which authenticates you as your HA user automatically. The direct
  port expects an AtlasMedia access token (console dev login on a local
  test instance, or a paired device's token).
- **TV cannot pair:** the TV must reach this host on port `8787`
  (same network). If the QR code opens a page you cannot sign in to,
  open the **AtlasMedia** panel in Home Assistant instead: it lists the
  waiting TV. The add-on log says which pairing link it chose; set
  `pairing_url` to override it.
- **Console 404s:** usually means `console_enabled` is off, or you
  are hitting a different service on port 8787.

## Browser player

Select **AtlasMedia** in the Home Assistant sidebar. The panel opens the
AtlasMedia Player for the browser, signed in as your Home Assistant user:

- **Home**: continue watching, titles recently added to your library, and
  trending and popular films and series.
- **Discover**: films or series by catalog (popular, trending, new, top
  rated, Greek) and genre, loading more as you scroll.
- **Search**: films and series by title.
- **Library**: your profile's library with filters (movies, series, in
  progress, unwatched) and sorting.
- A **title page** with Play or Resume, add to or remove from your library,
  seasons and episodes with your watched marks, and cast.

The admin tools (history, lists, ratings, import, account and devices) are in
the **Console**, linked at the bottom of the menu and at `/console`.

On the home network the same player is at `http://<homeassistant-ip>:8787/`.

### Playback

Browser playback streams through one source: your AIOStreams link in the
`aiostreams_url` option. AIOStreams combines and ranks the add-ons you set up
there; the server builds no provider links of its own. It needs FFmpeg and
ffprobe (included in the add-on) and converts compatible direct HTTPS
sources to HLS. **Next source** switches releases. For standalone Node
deployments set `AIOSTREAMS_URL`. The link can contain access keys and all
signed-in users share it, so disable development login before granting
access to other users.

It supports two
concurrent conversions. Subtitle preference is Greek, English, German, then
French. Embedded text follows the video clock. For external captions the
player checks file and release matches and applies timing corrections when
multiple samples agree. Episode recaps and intros skip automatically when
timing markers are available. Choose **Undo** to return to a skipped section.

### Dashboard buttons

The player can open on a given page, so a dashboard button can take you
straight to Discover, Search or Library. Add a card like this to a dashboard
(Edit dashboard, Add card, Manual):

```yaml
type: grid
columns: 4
square: false
cards:
  - type: button
    name: AtlasMedia
    icon: mdi:play-box-outline
    tap_action:
      action: navigate
      navigation_path: /hassio/ingress/local_nemesis
  - type: button
    name: Discover
    icon: mdi:compass-outline
    tap_action:
      action: navigate
      navigation_path: /hassio/ingress/local_nemesis/discover
  - type: button
    name: Search
    icon: mdi:magnify
    tap_action:
      action: navigate
      navigation_path: /hassio/ingress/local_nemesis/search
  - type: button
    name: Library
    icon: mdi:bookshelf
    tap_action:
      action: navigate
      navigation_path: /hassio/ingress/local_nemesis/library
```

The add-on's slug is the part after `/hassio/ingress/` in the address bar
when the AtlasMedia panel is open (`local_nemesis` for a local install; an
install from the add-on store uses a different prefix).

## Player sensors and cinema mode

The AtlasMedia Player integration creates the sensors on each player's device
(**Settings → Devices & services → AtlasMedia Player**). They follow the same
state the media player uses, delivered over the local socket, so no MQTT
broker is involved.

- **Playback active**: on while playing, paused or buffering, off when stopped,
  unavailable when the player is offline. Use it for cinema mode.
- **Player connected**: tells a disconnect apart from a stop.
- **Playing**, **Paused**, **Buffering**: one sensor per state.
- **Playback session**: the playback state, with the latest details as attributes.
- **Playback status**, **Current title**, **Foreground app** and
  **Last remote or touch activity** come from the player itself.
- Detail sensors (media type, IMDb ID, season, episode, position, duration,
  remaining time, progress, resolution, source, playback engine) become
  available when the player reports them.

## Home Assistant media players

Each AtlasMedia player can be a full media player in Home Assistant: play, pause,
stop, seek, next episode, volume and mute, the title and episode on screen with
its poster, position and source, and **play a title** (`media_player.play_media`
with an IMDb id such as `tt1219024`, or `tt1219024:1:2` for an episode).

1. Enable the AtlasMedia Player integration in this app and restart Home Assistant Core after the install notification.
2. Open AtlasMedia Player 6.5 or later on your home network and pair it with the server.
3. In **Settings → Devices & services → Add integration → AtlasMedia Player**, select your player. Existing entries reconnect automatically.

The media player and its sensors use the paired LAN WebSocket and a local socket shared with Core. Its transport attribute reads **native**. No broker, extra port or Home Assistant token is needed. Older clients that only speak MQTT can still be controlled, but nothing in this add-on requires a broker.

### Casting to Google Cast

While a stream plays in the browser player, press **Cast** and pick a Google Cast device; the video and active subtitles (including offset and translation so far) play on that device. Closing the player or switching streams stops casting.

The media player entity also has services:

```yaml
action: nemesis_player.cast
target:
  entity_id: media_player.living_room_tv
data:
  device: Living Room TV   # optional: first available device when empty
  # media_id: tt1219024    # optional: defaults to what the player is playing
  # position: 120          # optional
  # skip_mode: auto        # optional: auto, button or off
```

- `nemesis_player.cast` resolves the stream and subtitles on the server and starts it on the Google Cast device. Intro and recap skipping polls the Cast device's playback position and sends a Cast seek; subtitle sync alignment runs before casting (and the web player reloads the Cast media with the corrected WebVTT track when its sync/offset changes).
- `nemesis_player.stop_cast` stops casts started from that player (optional `session_id`).
- `nemesis_player.cast_devices` returns the Google Cast devices found on the home network.

Discovery uses mDNS and a home-network scan. If your Cast devices are on another VLAN, set `cast_devices` in the add-on options. Restart Home Assistant Core once after updating the add-on so it loads integration version 3.1.0.

Optional, per player (**Reconfigure**): an **Android TV remote** entity, so the
media player can turn the TV box on and off, and another **media player** (the
TV or a receiver) to use for volume instead of the player's own.

Turn off `home_assistant_integration` to manage the integration yourself. An
older copy the add-on replaces is kept in the add-on's `/data/integration-backups`.


## Server and player logs (5 days)

The server keeps structured logs for five days in `/data/logs` (daily `.jsonl` files, deleted after five days). It records player diagnostic uploads (errors, subtitle sync steps, translation history), player connect/disconnect and reported errors, plus translation, stream/transmission, subtitle sync, cast and server errors. Secrets such as bearer tokens and API keys are redacted.

The add-on log prints an AI-readable LAN link at startup:

```text
AI log link http://<homeassistant-ip>:8787/logs?token=<access_token>
```

The token is generated once and saved in `/data/logs/access_token` (set `NEMESIS_LOG_TOKEN` to choose your own). `GET /logs?token=...` returns plain text, one entry per line. Filters: `since`/`until` (ISO or `30m`, `24h`, `5d`), `category=player,translation,stream,sync,cast,server`, `level=warn,error`, `source`, `q`, `limit`, and `format=json|ndjson`. Signed-in owners can also call `GET /api/logs` with their bearer token. Players upload their diagnostic journals to `POST /api/logs/player` (deduplicated).

## License and credits

GPL-3.0-or-later; see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). This product uses the TMDB API but is not endorsed or certified by TMDB.
