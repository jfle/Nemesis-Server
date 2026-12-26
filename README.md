<p align="center"><img src="addons/nemesis/icon.png" width="96" alt="AtlasMedia Server logo"></p>

# AtlasMedia Server

Your own home server for the [AtlasMedia Player](https://github.com/jfle/Nemesis).
It keeps every profile's library, watch history, resume points, ratings,
favorites and lists in one place on your Home Assistant machine, so every TV,
tablet and browser in the house picks up where the last one stopped. No cloud
account, no subscription, and nothing leaves your network unless you turn on
remote access.

**Install:** add `https://github.com/jfle/Nemesis-Server` to the Home
Assistant Add-on Store and install **AtlasMedia Server**. Step by step:
[INSTALL.md](INSTALL.md).

## What you get

### One library for every screen
- **Profiles** for each person in the house, with their own library, history,
  ratings, lists and settings. Invite other Home Assistant users to share a
  profile.
- **Library** of films and series with watched marks per episode, hide,
  favorite, personal ratings and notes.
- **Continue watching** with exact resume points, synced to every paired
  player within seconds.
- **Watch history** that is never rewritten: every play, finish and
  "mark as watched" is kept, and the current state is worked out from it.
- **Lists**: a watchlist plus your own lists, in the order you choose.
- **Settings sync**: player preferences follow the profile to a new device.

### Pair a TV in seconds
- The player shows a QR code and a short code. Scan it with a phone that is
  signed in to Home Assistant, or open the **AtlasMedia** panel in Home
  Assistant: the waiting TV is listed there, one tap approves it.
- No passwords are typed on the TV and the server never sees your Home
  Assistant password. Each device gets its own session that you can sign out
  from the console.

### A player in the Home Assistant sidebar
- The **AtlasMedia** panel opens a browser version of the player, signed in as
  your Home Assistant user: **Home**, **Discover**, **Search** and
  **Library**, title pages with seasons and episodes, and playback through
  your AIOStreams link. Dashboard buttons can open it straight on Discover,
  Search or Library (see the add-on documentation).

### An admin console
- Opens from **Console** in the player's menu (or `/console`) and signs you
  in the same way, on any device, including through Home Assistant Cloud.
- **Library** with search, filters, sorting, bulk actions and a title page
  with cast, seasons, episode ratings and your watched marks (TMDB details
  when a TMDB token is set).
- **Discover** for browsing films and series by genre, year, rating,
  streaming service and trends, with one-click "add to library".
- **History** with totals, an activity chart and continue watching.
- **Lists, ratings and favorites** to edit from a big screen.
- **Calendar** of upcoming episodes for the series in your library, as a
  page, an `.ics` download or a subscription link for Google or Apple
  Calendar.
- **New-episode notifications** for series you follow, with per-series mute.
- **Devices and sessions**: see what is paired and sign devices out.
- **Export** all of a profile's data as JSON at any time.

### Web player
- Play titles in the browser from the focused **AtlasMedia Cast & Remote**
  page: continue watching, search your library to cast (movies directly,
  series via episode picker), or open a stream URL/local file, with resume,
  automatic subtitle choice and timing correction, and intro/recap skipping
  with Undo. It streams through your AIOStreams link, set in the add-on's
  `aiostreams_url` option. Full Discover/Search/Library browsing stays in the
  Android AtlasMedia Player; library/history/import/admin tools stay in the
  Console. A glass menu bar switches between **Home**, **Discover**,
  **Library**, **History** and **System** (which opens the Server Console)
  inside the same UI. Discover carries the Android player's catalog groups
  and filters (type, catalog/categories/services, genre, year, rating,
  mood, time/episode length, seasons, completion, best match, hide watched,
  sort, episode cap, instant only, custom keyword, load more), including
  personalized "Best match" order from recently finished titles and the
  "Similar to …" note on each card.
- **Cast with subtitles** from the web player or the Home Assistant
  `nemesis_player.cast` service to a Google Cast device on the home network.
  The active subtitle track, timing offset and translation travel with the
  video; intro/recap skipping and subtitle timing resync also control the Cast
  session. A modern iPhone-sized cast remote (Play/Pause, seek bar, ±10s,
  Skip intro/Undo, Stop) opens in the player, with glass overlays and the new
  AtlasMedia branding across every page.
- **One subtitle-translation key for every screen.** Set a DeepSeek key once
  in the add-on's `deepseek_api_key` option, or list providers in
  `translation_providers` to fix their order (including `opencode-go` with an
  OpenCode Go subscription key). Every client translates through the server,
  so no device stores or sends a provider key.
  Automatic subtitle order matches the Android player: built-in Greek, online Greek, online subtitles translated into Greek, then the video's own built-in subtitles translated, with English fallback. Translation retries dropped batches with backoff and stops only on permanent provider errors.

### Five-day logs, readable by AI over the LAN
- Structured logs stay for five days in `/data/logs`: player diagnostics and errors, translation failures, stream/transmission errors, subtitle sync failures and Cast errors.
- Open the LAN link printed at startup (`http://<homeassistant-ip>:8787/logs?token=<token>`) for plain text one entry per line; filter with `since`, `category`, `level`, `source`, `q`, `limit` or get JSON with `format=json`. Token lives in `/data/logs/access_token`.

### Cinema mode built in
- With the Mosquitto broker add-on running, every AtlasMedia player gets
  **Playback active**, **Playing**, **Paused**, **Buffering** and **Player
  connected** sensors in Home Assistant, plus a **Playback session** sensor
  with the title and progress. Dim the lights when a film starts and bring
  them back on stop, with no YAML and no polling.

### Remote access, done safely
- Optional: set your DynDNS name or static public IP and forward one port on
  your router. Players switch to the remote address automatically when they
  leave home.
- The remote port is HTTPS only, uses your Let's Encrypt / DuckDNS
  certificate or a self-signed one that players pin, has no browser console
  and no test login, limits requests per address and locks out repeated
  failed sign-ins.
- Home Assistant Cloud (Nabu Casa) users can use their remote UI address
  instead.

### Bring your existing library
- **Import** a Stremio library export from the console (dry run first) to
  bring over saved titles, watched episodes and progress. The import is
  one-way; AtlasMedia does not connect to any Stremio account afterwards.

## Requirements

- Home Assistant OS or Supervised (for the add-on) on a 64-bit ARM
  (aarch64) or x86-64 machine. A Raspberry Pi 4/5 or any mini PC works.
- AtlasMedia Player 6.1 or later on Android TV, Google TV or an Android tablet.
- Optional: a free [TMDB](https://www.themoviedb.org/settings/api) read
  access token for posters, cast, episode details, the calendar and
  notifications.

## Privacy

Everything is stored in the add-on's own data folder on your Home Assistant
machine and is included in Home Assistant backups. The server keeps no
third-party passwords or keys; players sign in with their own revocable
tokens. Remote access is off until you turn it on.

## Running it without Home Assistant

The same server runs with Docker or Node 24 on any Linux machine. That setup
is aimed at people comfortable with a terminal: see
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#deployment).

## Documentation

- [INSTALL.md](INSTALL.md): install, pair a TV, remote access, backups,
  troubleshooting.
- [Add-on options](addons/nemesis/README.md): every option of the Home
  Assistant add-on.
- [CHANGELOG](addons/nemesis/CHANGELOG.md)
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): API, data model, building and
  testing. The API contract is [openapi.yaml](openapi.yaml).

## License

AtlasMedia Server is free software: you can redistribute it and/or modify it under the terms of the [GNU General Public License version 3](LICENSE) or (at your option) any later version. It comes with no warranty. Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Credits

<img src="docs/tmdb-logo.svg" alt="TMDB" height="24">

This product uses the TMDB API but is not endorsed or certified by TMDB. Metadata and images come from [The Movie Database (TMDB)](https://www.themoviedb.org).

## Legal

AtlasMedia Server stores your library and viewing history. It does not host,
index or provide any films, series or streams.
