# Installing AtlasMedia Server

About ten minutes from nothing to a paired TV. You need Home Assistant OS or
Supervised (Settings › Add-ons must exist) and an Android TV / Google TV box
or Android tablet on the same home network.

- [1. Add the repository and install](#1-add-the-repository-and-install)
- [2. Start it](#2-start-it)
- [3. Open the console](#3-open-the-console)
- [4. Install the player and pair it](#4-install-the-player-and-pair-it)
- [5. Optional: TMDB details](#5-optional-tmdb-details)
- [6. Optional: remote access](#6-optional-remote-access)
- [7. Optional: bring your existing library](#7-optional-bring-your-existing-library)
- [Backups and updates](#backups-and-updates)
- [Troubleshooting](#troubleshooting)

## 1. Add the repository and install

1. In Home Assistant open **Settings › Add-ons › Add-on Store**.
2. Open the **⋮** menu (top right) › **Repositories**, paste
   `https://github.com/jfle/Nemesis-Server`, select **Add**, then **Close**.
3. Find **AtlasMedia Server** in the store (reload the page if it does not show
   yet) and select **Install**.

Home Assistant builds the add-on on your machine. That takes a few minutes
the first time (longer on a Raspberry Pi).

## 2. Start it

1. On the add-on page switch on **Show in sidebar** and **Watchdog**, then
   select **Start**.
2. Open the **Log** tab. After a few seconds you should see
   `nemesis-server … listening on http://0.0.0.0:8787` and a line saying
   which pairing link it chose.

Nothing has to be configured. On first start the add-on creates a private
signing secret, finds this machine's address on your home network, and points
TV pairing at its own Home Assistant panel.

## 3. Open the console

Select **AtlasMedia** in the Home Assistant sidebar. The AtlasMedia Player opens,
signed in as your Home Assistant user, and your account and first profile are
created. The admin console is under **Console** in its menu. To play in the
browser, paste your AIOStreams link into the add-on's `aiostreams_url` option. Other
people in the house who have a Home Assistant login get their own account the
same way.

## 4. Install the player and pair it

1. Install AtlasMedia Player on the TV: follow the player's
   [INSTALL.md](https://github.com/jfle/Nemesis/blob/main/INSTALL.md).
2. In the player open **Settings › AtlasMedia Server & stream source** and enter the address of your
   Home Assistant machine, for example `192.168.1.10` (port `8787` is added
   for you). `homeassistant.local` also works on most networks.
3. The TV shows a QR code and a code such as `WXYZ-4821`. Either:
   - scan the QR code with your phone (signed in to the Home Assistant app
     or website) and approve, or
   - open the **AtlasMedia** panel in Home Assistant on any device: the waiting
     TV is listed at the top; select **Approve**.
4. The TV shows the profile name and starts syncing.

## 5. Optional: TMDB details

Posters, cast, episode lists, the calendar and new-episode notifications use
TMDB. Create a free account at [themoviedb.org](https://www.themoviedb.org/),
copy the **API Read Access Token** from
[Settings › API](https://www.themoviedb.org/settings/api), paste it into the
add-on's **Configuration › TMDB Read Token**, save and restart the add-on.

**Subtitle translation (optional).** To translate subtitles when none exist in
your language, create a DeepSeek key at
[platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) and
paste it into **Configuration › DeepSeek API Key**. It is set once here and
used by the browser player and every paired player, so no device needs its own
key: the browser player never sees it, and paired players fetch it once.

## 6. Optional: remote access

Players use the home address at home. To keep syncing away from home, pick
one:

**Home Assistant Cloud (Nabu Casa).** Put your remote UI address
(Settings › Home Assistant Cloud › Remote control, for example
`https://abcd1234.ui.nabu.casa`) into **Nabu Casa URL** and restart. Pairing
links then work from anywhere.

**Your own DynDNS name or public IP.**
1. Recommended: install the **Duck DNS** or **Let's Encrypt** add-on so a
   trusted certificate exists in `/ssl` (`fullchain.pem` / `privkey.pem`).
   Without one, AtlasMedia makes its own certificate and players pin it.
2. Set **Remote access host** to your DynDNS name (for example
   `myhome.duckdns.org`) or static public IP, keep **Remote access port**
   at `8788`, save and restart.
3. On your router forward **TCP 8788** to your Home Assistant machine's
   port **8788**.
4. Players paired at home receive the remote address automatically (players
   already paired get it the next time they renew their sign-in, within a
   few minutes). The console shows the remote address and, for a
   self-signed certificate, its fingerprint so you can compare it with the
   one the player shows.

The remote port only serves players: no console, no test login, per-address
limits and a lock-out after repeated failed sign-ins. Pair new devices at
home or through the Home Assistant panel.

## 7. Optional: bring your existing library

Coming from Stremio? In the console open **Import**, select your Stremio
library export (JSON), run a **dry run** to see what would be imported, then
import. Saved titles, watched episodes and progress are added to the current
profile. You only need to do this once.

## Backups and updates

- **Backups:** a normal Home Assistant backup that includes the
  AtlasMedia Server add-on contains the whole database and its signing secret.
- **Updates:** new versions appear in the Add-on Store like any other
  add-on. Your data is kept.
- **Moving from an older server:** stop it, copy its `nemesis.db` into the
  root of the Home Assistant `config` folder, then start the add-on for the
  first time. It copies that file once and never overwrites its own
  database later.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| AtlasMedia Server does not appear in the store | Reload the store page. Check **⋮ › Repositories** lists the URL without typos. |
| Build fails | Open **Settings › System › Logs › Supervisor**. Usually a network hiccup while downloading packages: select **Rebuild** / **Install** again. |
| TV says it cannot reach the server | The TV and Home Assistant must be on the same network. Check the address and that nothing else uses port 8787. |
| QR code opens a page asking for a token | Open the **AtlasMedia** panel in Home Assistant instead and approve the TV there. If it keeps happening, set **Pairing link** in the add-on options to your Home Assistant address followed by `/` and the add-on's slug (the last part of the panel's URL). |
| QR code page does not open on the phone | The phone must reach Home Assistant: same Wi-Fi, or Home Assistant Cloud set in **Nabu Casa URL**. |
| Remote access does not work | The log must say `remote access: HTTPS on port 8788`. Check the router forward, and test from mobile data rather than your Wi-Fi. |
| Pairing worked but nothing syncs away from home | Wait a few minutes for the player to renew its sign-in, or add the remote address under **Settings › AtlasMedia Server & stream source › Add another address for this server** in the player. |
