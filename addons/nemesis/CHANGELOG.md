# Changelog

## 1.27.0

Home and Search 2.0 now share personalized picks. Starting a title removes it from suggestions without treating it as a like. Completed titles, feedback and ratings help shape future picks. Where movie history is exclusively in English, recommendations favour English originals without limiting direct title searches.

When AI is configured, the provider receives descriptions and viewing preferences to compare tone, themes and character dynamics and explain its choices in Greek. Use Player 6.26.0 for the new Home row.

## 1.26.0

The AI can now choose titles in Search 2.0. It picks from titles the profile has not watched, using what the profile watches and likes, and gives a reason for each. It needs a configured AI provider, which receives the titles, genres and people that describe the profile's taste. Phrases such as "series like Sons of Anarchy on Netflix" now find similar titles. The matching page needs AtlasMedia Player 6.24.0.

Search 2.0 now also shows what the profile likes: the genres and categories it watches most, and the actors it has seen most in each. The whole history counts. Biographies are a new category, and a search can accept any of several actors.

## 1.25.0

Adds the service behind Search 2.0 in the AtlasMedia Player app: one search with combined filters for people, genres, categories, streaming services and years, and suggestions of titles the profile has not watched. Answers to suggestions and saved rows are kept per profile. If an AI provider is configured, it can also interpret phrases; without one, the filters named in the phrase are used. Discover and Search work as before.

## 1.24.1

The browser player uses only streams up to 1080p again, like casting. The server shrank 4K streams to 1080p anyway, so they cost processor time and bandwidth without a better picture. If a title has only larger streams, the player says so, and "Instant only" does not list it. TVs and tablets with the AtlasMedia Player app are not affected.

## 1.24.0

Every Home Assistant user now has a library and watch history of their own, which start empty. One profile is the master: TVs and tablets are linked to it by default, whoever approves them, and the person approving can choose their own library instead. On existing servers the master is the profile your TVs already use. The first Home Assistant account to open AtlasMedia used to be given the existing library even if it belonged to someone else; if so, it leaves that library and gets its own. A browser shared by two Home Assistant users no longer stays signed in as the previous one.

The browser player can use 4K streams again, after the 1080p ones. Casting uses streams up to 1080p: casting a larger stream from the player switches to a 1080p one first, or says that none was found.

## 1.23.0

The browser player now uses only streams up to 1080p, and shows them at up to 1080p instead of 1280 pixels wide. If a title has only larger streams, the player says so, and "Instant only" no longer lists it. On a Raspberry Pi 5, HEVC video is decoded by the Pi's video hardware, which leaves more of the processor free. 4K streams, now used only when casting a title directly, play at 1280 pixels wide instead of 854 and without skipped frames. If the hardware decoder is missing or fails, the server uses software decoding. The add-on asks for access to the video hardware for this. The descriptions of the add-on settings show again; a formatting error had hidden them.

## 1.22.1

The add-on now talks to Home Assistant's Supervisor over its own private socket instead of the network address that a future Home Assistant version removes, so the "called the Supervisor API over TCP" warning no longer appears. Older Supervisor versions keep working as before.

## 1.22.0

The browser player has a Search page for finding any movie or series by title. Browser playback and casting are smoother: video is always converted to 8-bit with a bitrate limit, 4K sources use a smaller picture that the server can convert in real time, and up to a minute is buffered ahead. The browser stops buffering while a TV is casting the same stream, and dropped source connections are resumed. Choosing a series now shows its episode list, which was missing. Opening the Library page directly no longer returns to the sign-in screen. Pressing Back during a video closes only the player, closing an episode returns to its episode list, and Continue watching updates when a video closes.

## 1.21.2

The browser player now says plainly when the online subtitle search found nothing for a title, points to translating the video's built-in subtitles, and offers Retry if the search request failed. The same clear notice is shown when the video has neither online nor built-in text subtitles.

## 1.21.1

Web player subtitles follow the Android player order: built-in Greek, online Greek, online subtitles translated into Greek, then the video's own built-in subtitles translated, with English fallback. Built-in translation now matches Android's retry behavior: permanent provider errors stop it, while failed or rate-limited batches keep retrying with backoff. Translation errors keep the provider HTTP status for this decision.

## 1.21.0

Discover in the browser player matches the AtlasMedia Player: Best match order from recently finished titles, Similar to notes, mood, time or episode length, seasons, completion and hide-watched filters, with missing-data notices.

## 1.20.2

Use full embedded text tracks in any language and keep online translation sources beyond the first four results.

## 1.20.1

Try available Greek subtitles before translating embedded or online subtitles.

## 1.20.0

**OpenCode Go translation provider.** `translation_providers` can now list the built-in `opencode-go` provider, which calls the Go-only gateway `https://opencode.ai/inference/go/openai/v1` with an OpenCode Go API key (default model `deepseek-v4.1-flash`, optional `model`). Requests identify the server with its own User-Agent, send a stable `x-opencode-session` per profile, use JSON output and disable DeepSeek thinking for translation so requests stay quick and consume only the Go allowance. Failed provider responses now log their status and error message for easier diagnosis.

## 1.19.0

**Incremental library sync for paired players.** New `GET /api/sync/library` returns the default library, history and continue-watching in one round-trip. The first call is a full snapshot with a `cursor`; later calls with `?since=<cursor>` return only the library items, removals and history targets that changed, while continue-watching stays a small whole list. This lets AtlasMedia Player update its cached library in the background without re-downloading everything and keeps the Library page fast while scrolling.

## 1.18.3

**Fixed built-in subtitle translation stopping midway when a provider returns a bad batch.** Chat models occasionally return an incomplete or malformed JSON reply for some subtitle batches (for example DeepSeek dropping or merging a line). The server now retries such a reply on the same provider by splitting the batch in half and translating the parts, recursively down to single lines, before failing over to another provider. This keeps the rest of a long built-in translation running instead of returning an error that stops the player after its retries.

**Server-managed translation key is no longer shadowed by a stale profile key.** When the add-on's DeepSeek key was configured, an older per-profile DeepSeek entry with the same id was still tried as a fallback and returned 401, so any primary hiccup escalated into a failed batch. The server now keeps its own provider for that id and ignores duplicate profile entries with the same id; other profile providers (OpenAI, Gemini, etc.) remain available as fallbacks.

## 1.18.2

**Fixed paired TVs and tablets losing their server session and library after a dropped refresh response.** AtlasMedia Player refreshes its access token every 12 minutes (or after a `401`). If the server rotated the refresh token but the response was lost, retried by OkHttp, or arrived after a concurrent duplicate request, the client presented the old token again; the server treated that as reuse and revoked the whole session family, so the TV/tablet showed a disconnected server and empty library until re-paired. Refresh rotation is now idempotent while the successor token is unused: a retried request receives the same successor and the session stays alive. Refresh tokens are sealed at rest (AES-GCM, key derived from the server token secret) so the same successor can be returned without storing plaintext. Replaying an older token after its successor has actually been rotated is still treated as theft and revokes the session; login/logout, device pairing and all existing sessions keep working. New migration: `0008_refresh_token_replay.sql`. Devices already revoked by the old behavior must be paired once more after this update.

## 1.18.1

**Fixed the Discover catalog chips duplicating over and over.** The catalog strip grouped entries with a condition that treated the empty base group as missing on every item, so Popular/Trending/etc. were emitted once per base catalog (five to six repeated copies). Groups are now collected uniquely and rendered as clean labeled rows: base catalogs, Categories and Services, with mobile rows wrapping under the label. Filters/logic are unchanged; a regression test asserts each catalog chip is emitted only once.

## 1.18.0

**Discover is back in the web player, with the Android player's filters.** The glass menu bar now has **Home, Discover, Library, History, System**. Discover uses the same catalog groups and filters as AtlasMedia Player: Movies/Series type switching; catalog chips for Popular, Trending this week, New releases/New series, Top rated, Greek and Limited series (series, with episode cap); Categories for Documentaries and the factual themes (Reality, Speed, Restoration, Auctions & storage, Science & nature), plus a custom keyword category; dynamic streaming-service catalogs for the profile region; glass filter pills opening an option sheet for Genre, Year (recent years/decades/Before 1980), Rating (6+/7+/8+), Sort (Popular/Highest rated/Newest/Oldest) and Episodes; Instant-only toggle with availability checking and caching; Clear filters; Load more. Tiles play/cast immediately (movies direct, series via the episode picker) in the same glass UI. Invalid filters are hidden per catalog, matching the Android behavior.

## 1.17.0

**Glass menu bar in the Cast & Remote web player: Home, Library, History and System.** A frosted segmented menu now sits in the top bar on every page (full-width touch row under the brand on phones). **Home** keeps the welcome panel and Continue watching; **Library** is the searchable Library-to-cast grid with type filter and the series episode picker; **History** shows 30-day viewing stats and recent titles (poster, watched/in-progress badge and progress, episode, plays and date) that can be played/resumed and cast; **System** links straight to the AtlasMedia Server Console. All pages share the same AtlasMedia glass design, top bar, route handling (`#/home`, `#/library`, `#/history`) and existing iPhone cast remote.

## 1.16.0

**The web player is now a focused Cast & Remote page.** The duplicate Discover, Search, Library and title pages were removed from the browser player; the Android AtlasMedia Player keeps the full TV browsing experience, and the server Console keeps library/history/import/admin tools (all APIs are unchanged and legacy `/discover`, `/search`, `/library` links open the same focused page). The new page has an AtlasMedia glass top bar, a welcome panel, Continue watching, a searchable Library-to-cast grid (movies play directly; series open an episode picker), and an "Open stream or URL" action for local files or links. Starting playback still opens the Cast button and the iPhone-sized glass remote (Play/Pause, seek, ±10s, Skip/Undo, Stop) as soon as a stream is cast. The glass layout is mobile-first with safe-area padding for iPhone screens.

## 1.15.0

**New AtlasMedia web player design and brand.** Every web player page (Home, Discover, Search, Library, title/episode pages and sign-in) has been redesigned around the AtlasMedia name and logo: the new icon appears in the navigation rail, welcome banner, sign-in card and browser favicon; pages share a deeper ambient background, glass navigation rail, rounded poster cards, the AtlasMedia welcome panel and cleaner title/episode layouts. Modal overlays, the player window, toasts, menus and buttons use transparent glass with blur, and the layout adapts to small screens and iPhone safe areas.

**iPhone-sized cast remote.** Starting a cast opens a modern full-screen remote designed for an iPhone screen (and centered as a phone-shaped glass card on desktop): Play/Pause, seek bar with live position/duration, -10s/+10s, Skip intro/recap and Undo when available, and Stop casting. Minimize returns to the player with a Remote button to reopen it. The remote polls the Cast device once a second (`GET /api/cast/status?sessionId=…`) and sends Play/Pause (`POST /api/cast/play|pause`), seek and skip commands to the Cast device.

## 1.14.1

**Fixed the web player's Cast button showing "Route not found".** The browser player called `/api/api/cast/...` (the shared `api()` helper already adds `/api`), so device discovery, starting casting, subtitle sync updates, Skip/Undo cast controls and stop casting all hit a missing route. The player now uses `/cast/devices`, `/cast/start`, `/cast/subtitles`, `/cast/skip`, `/cast/seek` and `/cast/stop` through the normal API helper; a regression test checks both the web player and console bundles.

## 1.14.0

**The server keeps logs for five days, ready for an AI to read over the LAN.** Structured entries are written as daily JSONL files under `logs/` in the add-on data folder (`/data/logs`, automatically included in backups) and older than five days are removed. Captured categories:

- `player`: player diagnostic uploads (errors/crashes with stack frames, subtitle sync log, translation history), player connect/disconnect and reported playback errors.
- `translation`: server translation requests/failures, provider batch failures, live browser translation failures and cast translation fallback.
- `stream`: stream source lookup failures, FFmpeg segment failures/timeouts, cast source probe failures, `/api/web/media` request failures.
- `sync`: subtitle sync alignment failures and player sync-journal entries.
- `cast` and `server`: cast LOAD/reload/seek failures and unhandled server errors.

**Player logs**: AtlasMedia Player ships its bounded diagnostic journals to `POST /api/logs/player` every 20 seconds when changed; the server deduplicates entries by content, so restarts or retries do not duplicate lines. Older player versions that do not upload yet still have their connection events and reported errors logged.

**AI-readable LAN link**: the add-on log prints a link like `http://<homeassistant-ip>:8787/logs?token=<token>` (the token is generated once and saved in `/data/logs/access_token`, or set `NEMESIS_LOG_TOKEN`). Opening it returns plain text with one entry per line (header explains range/retention/filters). Query parameters: `since`/`until` (ISO or `30m`, `24h`, `5d`), `category` (comma list, e.g. `player,translation,stream,sync`), `level` (`debug,info,warn,error`), `source`, `q`, `limit` (default 2000, max 20000), and `format=text|json|ndjson`. Signed-in owners can also use `GET /api/logs` with their bearer token.

## 1.13.0

**Intro and recap skipping keeps working while casting.** Cast sessions now poll the Cast device's playback position (media `GET_STATUS`) and, in auto mode, send a Cast `SEEK` to the end of an intro/recap marker when playback enters it. The web player sends its loaded markers and intro-skip mode with the cast, and the **Skip** and **Undo** buttons control the Cast device while casting. Home Assistant casts fetch the episode markers server-side and default to auto skip; `nemesis_player.cast` accepts optional `skip_mode` (`auto`, `button`, `off`).

**Subtitle resync reaches the Cast device.** When the web player's automatic sync check finds a timing offset (or you change the subtitle offset, choose another subtitle, load local subtitles, translate, or finish a live translation), the server applies the updated cues and LOADs the Cast media again at its current position with the new WebVTT track URL, so the Default Media Receiver actually picks it up. Home Assistant casts run the server-side subtitle sync alignment before the first `LOAD`, so non-exact online subtitles start with corrected timing.

## 1.12.0

**Cast a stream with its subtitles to a Google Cast device.** While a stream is playing in the browser player (the Home Assistant panel, `/web-player` or the console), press **Cast**, choose one of the Google Cast devices found on the home network, and the same video and active subtitles (including the chosen subtitle, timing offset and translation so far) play on that device. The Cast button becomes **Stop casting**, and closing or switching streams stops the cast. Subtitles are sent as a WebVTT text track served by the server and refreshed as live translation or timing changes arrive.

**Cast from Home Assistant.** The AtlasMedia Player integration adds three entity services on each `media_player` entity:

- `nemesis_player.cast` casts the stream playing on the AtlasMedia player, with subtitles, to a Google Cast device. Leave `device` empty to use the first available device, or pass a friendly name/host; optional `media_id` and `position` cast a specific title or start point without relying on what is on the TV.
- `nemesis_player.stop_cast` stops casting sessions started from that player.
- `nemesis_player.cast_devices` lists the Google Cast devices found on the home network.

For titles cast from Home Assistant the server resolves the same AIOStreams source and subtitle plan as the browser player (including server-side translation when needed). The integration must be updated in Home Assistant (restart Core once after the add-on update) to load version 3.1.0.

**Cast device discovery** uses mDNS plus a home-network scan, so it also works from the add-on container without host networking. If devices are on another VLAN or discovery is blocked, list them in the optional `cast_devices` option (for example `192.168.1.9, Living Room=192.168.1.4`). Audio-only speakers appear in the list but cannot play video.

## 1.11.2

**Better audience-rating filters in Discover.** A rating filter now requires a much larger number of TMDB votes (for example 8+ needs 1,000 votes for a movie and 300 for a series; 7+ needs 500 / 150; 6+ needs 300 / 80), and "Highest rated" needs 1,000 movie votes or 300 series votes, so obscure titles with a handful of votes no longer appear as 8s. Theme and trending lists rank by a weighted score instead of a raw average.

**Account > Profiles layout fixed.** Profile names no longer collapse into a vertical column; each profile shows its name, id and actions on separate wrapped rows.

## 1.11.1

**The browser player no longer shows translation provider settings.** The provider list, the move up and down buttons, Remove, Add provider, the API key field and Save provider order are gone from the subtitle panel, because translation runs on the server and its providers are set in the add-on options or the console. The panel keeps "Choose subtitles" (the video's own and OpenSubtitles subtitles, used as they are or translated into Greek) and a short "Translate current subtitles" section with the target language and one button.

## 1.11.0

**The browser player finds Greek subtitles in the same order as AtlasMedia Player 6.11.1**: Greek built into the video; Greek from OpenSubtitles made for this exact file (hash or release name); the video's own subtitles in another language translated into Greek on the server while you watch; other Greek from OpenSubtitles, checked against the dialogue; the best OpenSubtitles subtitle in another language (English first) translated into Greek; and only then untranslated English. Translation uses the server's translation providers and starts at your playback position.

**Choose subtitles by hand**: under the video, "Choose subtitles" lists the video's own text subtitles and the OpenSubtitles results. Each can be used as it is or translated into Greek.

**Stored provider keys are encrypted.** Translation API keys saved per profile are now encrypted in the database (AES-256-GCM) with a key the add-on generates once in `/data/data_key`. It is separate from `token_secret`, so existing logins and paired players keep working and rotating `token_secret` never affects it. Keys saved before are encrypted on the next start. Keep `/data` backed up together: without `data_key`, encrypted keys cannot be read and must be entered again.

## 1.10.0

**Translation settings live on the server.** Provider API keys and their order are stored in the server database and applied to every client: the browser player and paired AtlasMedia players translate through the server and never receive a key. Set `translation_providers` in the options to fix an ordered list for every profile, or leave it empty and let a profile owner arrange the list in the web player.

Players older than AtlasMedia Player 6.10.0 asked `GET /api/ai/config` for the keys and now receive "Update AtlasMedia Player to translate through the server." Update the player.

## 1.9.1

**Nabu Casa found automatically**: with `nabu_casa_url` empty, the server asks Home Assistant Cloud for its remote address, so pairing links work from anywhere without typing it. A value you set yourself still wins.

## 1.9.0

**Nemesis Server is now AtlasMedia Server**, with a new logo of the Titan Atlas carrying the sky. The add-on, its sidebar panel, the browser player, the console and the Home Assistant integration (now "AtlasMedia Player") use the new name and icon.

This is an in-place update. The add-on slug, the `nemesis_player` integration, entity ids, events and stored data stay the same, so automations and dashboards keep working and paired players stay paired.

## 1.8.2

Console > Sensors displays the Home Assistant sensor and binary sensor states for each player, with searchable, copyable entity IDs. Devices without a registered integration show direct readings instead.

## 1.8.1

Operations groups dormant older pairings under the newest matching player until they send a report. Independently reporting devices stay separate, even when their names match.

## 1.8.0

Library now separates Remaining from Watched and checks for gaps across regular seasons.

Open Console > Operations for live and last-known player status. Profile owners can request diagnostics, library sync and signed updates through Home Assistant with Android 6.7 or newer. The bridge drops stale state after 50 seconds even when transport pings succeed.

## 1.7.1

**The app installs and updates again.** `config.yaml` carried an empty `services` key and a UTF-8 byte-order mark, and the same mark sat in front of `FROM` in the Dockerfile. Supervisor rejected the manifest, so the app dropped out of the app store with "has been removed from the repository it was installed from" — it kept running, but stopped getting updates. Both are gone, the 8788/tcp port is now described, and CI validates the manifest on every change.

No settings, data or entity IDs change. If your app is already installed, reload the app store and the warning disappears.

## 1.7.0

Home Assistant no longer needs an MQTT broker. The AtlasMedia Player integration 3.0 creates the media player, sensors and poster from the paired server connection and keeps the existing entity IDs, so cinema automations keep working.

Subtitle translation is configured once on the server (`deepseek_api_key`, or Save on server in the web player). The browser player translates through the server, and AtlasMedia Player 6.6 reads the same providers.

## 1.6.1

**One DeepSeek key for every screen.** Set `deepseek_api_key` under the app's configuration once. The browser player translates through the server, and paired AtlasMedia players fetch the key once, so no device needs its own. The key never reaches the browser page.

## 1.6.0

AtlasMedia Player 6.5 connects to the server on the home network for Home Assistant browsing, commands and status. Restart Core once to load integration 2.2.0. Existing devices retain their entity IDs. MQTT stays optional for sensors and older players.

## 1.5.1

Keep the Home Assistant media browser subscribed while players are connected so cached Library and Discover results arrive reliably. Skip unrelated device identifiers during discovery. Restart Core once after the update.

## 1.5.0

Set AIOStreams once in the Home Assistant app settings for web playback and paired Android players. Open /web-player for Library, Discover and local media. Restart Home Assistant Core after updating the integration to browse titles and episodes on AtlasMedia Player 6.4 devices.

## 1.4.1

- Home Assistant 2026.8 and later: the media player now joins the player's own MQTT device (next to its sensors) instead of creating a second device with the same name. Leftover empty devices are removed. The media player is named after the device (for example Living Room TV); entity ids stay the same.

## 1.4.0

- **AtlasMedia players as media players in Home Assistant.** The add-on installs the AtlasMedia Player integration (restart Home Assistant once). Every player then shows up under **Discovered**: add it and control it from Home Assistant with play, pause, stop, seek, next episode, volume, mute and play a title, with the title, episode, poster and position on the media player. The media player sits on the player's MQTT device with its sensors.
- Paired players on the home network get the MQTT broker login from the server, so they need no broker settings (needs a player release that includes it).
- Players set up by hand with the earlier local integration keep their media player and entity id; it now follows the player over MQTT.
- New option `home_assistant_integration` (on by default). The add-on needs write access to the Home Assistant configuration folder for this.

## 1.3.0

- The AtlasMedia panel in Home Assistant now opens the **AtlasMedia Player** for the browser: Home (continue watching, recently added, trending), Discover, Search and Library, title pages with seasons, episodes and watched marks, add to or remove from your library, and playback.
- Dashboard buttons can open the player straight on Discover, Search or Library (`/hassio/ingress/<slug>/discover` and so on). See **Dashboard buttons** in the documentation.
- Browser playback streams through one AIOStreams link, set in the new `aiostreams_url` option. The old private provider list (`/data/web-providers.json`) is no longer read.
- The admin console moved to **Console** in the player's menu (`/console`). TV pairing requests show on the player's Home page, with an Approve button.

## 1.2.8

- Install guides now name the player's settings page as it appears: **Settings › AtlasMedia Server & stream source**.

## 1.2.7

- Licensed under the **GNU GPL version 3 or later**; third-party notices are in THIRD_PARTY_NOTICES.md.
- **TMDB credit**: the console's Account page shows the TMDB logo and notice ("This product uses the TMDB API but is not endorsed or certified by TMDB").

## 1.2.6

- The AtlasMedia panel and the pairing page no longer show a sign-in page or a 401 after the profile they were signed in to is deleted or their session expires: they sign in again through Home Assistant on their own.

## 1.2.5

- Player sensors in Home Assistant: when the Mosquitto broker add-on runs, the add-on adds **Playback active**, **Playing**, **Paused**, **Buffering**, **Player connected** and **Playback session** to each AtlasMedia player's MQTT device, ready for cinema-mode automations. Broker credentials come from Supervisor; nothing to configure.
- Detail sensors (media type, IMDb ID, season, episode, position, duration, remaining, progress, resolution, source, engine) appear as soon as a player reports them and stay unavailable until then.

## 1.2.4

- Installs from the Home Assistant Add-on Store: add `https://github.com/jfle/Nemesis-Server` as a repository.
- No options needed on a fresh install. The add-on finds this host's home network address and points TV pairing QR codes at its own Home Assistant panel, which signs the phone in and lists the waiting TV.
- With remote access on, pairing QR codes still open the Home Assistant panel instead of the remote `/device` page, which has no browser sign-in.
- New optional `pairing_url` option to override the pairing link.
- The Home Assistant config folder is mounted read-only (it is only read for the optional `nemesis.db` seed).
- The console shows the remote address and the certificate fingerprint in the player's format.
