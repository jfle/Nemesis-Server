# Nemesis Server (Home Assistant add-on)

Profile, library, viewing-history and ratings server for the
[Nemesis player](https://github.com/), with a browser console for
administering profiles, library items and pairing. Runs as a local
Home Assistant add-on — no cloud account needed.

## Install

1. Copy this `nemesis/` folder to `/addons/nemesis` on your Home
   Assistant host (e.g. via the Samba / Studio Code Server share,
   ending up as `/addons/nemesis/config.yaml`).
2. In Home Assistant go to **Settings → Add-ons → Add-on Store**,
   find **Nemesis Server** (it appears under local add-ons) and
   click **Install**.
3. The first build compiles the server inside the add-on image and
   takes a few minutes on a Raspberry Pi. Wait for it to finish,
   then configure the options below and press **Start**.

These sources are a *local* add-on (no pre-built `image:` in
`config.yaml`), so Home Assistant builds it on your machine from
the `server/` subtree in this folder. Replace that subtree to
update the server code (see *Updating*).

## Configuration

| Option | Purpose |
| --- | --- |
| `tmdb_read_token` | TMDB API read token for movie/TV metadata lookups in the console and library. Optional. |
| `token_secret` | Secret (≥ 32 characters) signing auth tokens. **Leave empty** and the add-on auto-generates one on first start and persists it to `/data/token_secret` (mode `0600`), so sessions survive restarts. If you set your own, keep it secret — changing it later invalidates every existing login. |
| `public_base_url` | Explicit base URL for pairing links and calendar subscriptions. Leave empty to auto-derive it from `nabu_casa_url` + the Supervisor ingress path (recommended). Set a direct URL such as `http://homeassistant.local:8787` only for LAN-only setups. |
| `nabu_casa_url` | Your Home Assistant Cloud remote-UI origin, e.g. `https://your-instance.ui.nabu.casa` (Settings → Home Assistant Cloud → Remote UI). Used to derive the public URL when `public_base_url` is empty, so pairing QR codes work from any network. |
| `allow_insecure_config` | Start even when recommended settings are missing. For local testing only. |
| `console_enabled` | Serve the browser console at `/`. Turn off to expose only the API. |
| `public_host` | DynDNS name or static public IP for remote access. Empty (default) keeps Nemesis on the home network. |
| `public_port` | External port players use from outside; your router forwards it to Home Assistant's port `8788`. Default `8788`. |
| `ssl_certfile` / `ssl_keyfile` | Certificate and key in `/ssl` (Let's Encrypt / DuckDNS add-ons write `fullchain.pem` / `privkey.pem`). If they are missing, a self-signed certificate is generated once in `/data/tls` and players pin it. |

Defaults on first start: port `8787`, database at
`/data/nemesis.db` inside the add-on's persistent storage.

## Accessing it

- **Direct:** `http://<homeassistant-ip>:8787` — this is also the
  URL the Nemesis player / TV pairing flow uses (`public_base_url`).
- **Home Assistant sidebar:** the *Nemesis* panel appears in the
  sidebar after install (Ingress) and signs you in automatically.
  Pairing links and QR codes use the public base URL: with
  `nabu_casa_url` set (recommended) they route through Nabu Casa and
  work from any network; without it they use the LAN URL.
- **Browser sign-in via ingress:** when opened through the sidebar
  (or the Nabu Casa remote UI), the console and `/device` page sign
  you in automatically as your Home Assistant user — Supervisor has
  already authenticated you and forwards your identity in trusted
  headers (only accepted from the Supervisor proxy at `172.30.32.2`).
  First ingress sign-in provisions your Nemesis account and default
  profile. The panel is visible to all HA users (`panel_admin: false`);
  Nemesis owner/member roles still gate sensitive actions. Direct-port
  access keeps the normal dev/token sign-in.

### Remote access (DynDNS or static public IP)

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

Replace the `server/` subtree in this folder with newer server
sources, bump `version:` in `config.yaml`, then rebuild the
add-on (add-on page → **Rebuild** / reinstall). Your `/data`
(database and `token_secret`) is preserved across rebuilds — only
the image contents change.

## Troubleshooting

- **Logs:** open the add-on page in Home Assistant and check the
  log pane at the bottom after pressing Start.
- **No sign-in prompt over the direct port:** by design — browser
  sign-in happens through Home Assistant ingress (sidebar panel),
  which authenticates you as your HA user automatically. The direct
  port expects a Nemesis access token (console dev login on a local
  test instance, or a paired device's token).
- **TV cannot pair:** make sure `public_base_url` points at an
  address reachable from the TV (same LAN, correct hostname/IP and
  port `8787`), and that port `8787/tcp` is published (it is, by
  default).
- **Console 404s:** usually means `console_enabled` is off, or you
  are hitting a different service on port 8787.

## Browser playback

Open **Web player** in the Nemesis console or visit `/web-player` on the LAN.
Select **Play** or **Resume** on a library title, or open a series and choose
an episode. **Next source** switches releases. Manual file and URL playback
are separate options.

Automatic playback requires the Node server, FFmpeg and ffprobe (included in
the add-on). Store a JSON array of direct provider manifest URLs in
`/data/web-providers.json` inside the add-on. For standalone Node deployments,
set `WEB_PROVIDERS` to the private file path. Restrict the file to the server
account. Provider URLs can contain access keys. All signed-in users share the
configured providers, so disable development login before granting access to
other users. The source archive does not include credentials.

The server converts compatible direct HTTPS sources to HLS. It supports two
concurrent conversions. Subtitle preference is Greek, English, German, then
French. Embedded text follows the video clock. For external captions the
player checks file and release matches and applies timing corrections when
multiple samples agree. Episode recaps and intros skip automatically when
timing markers are available. Choose **Undo** to return to a skipped section.
