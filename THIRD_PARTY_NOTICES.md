# Third-party notices

AtlasMedia Server is licensed under the GNU General Public License, version 3 or (at your option) any later version. See [LICENSE](LICENSE).

## Runtime dependencies

| Component | License |
|---|---|
| Node.js (runtime, including `node:sqlite`) | MIT and bundled licenses |
| Hono (`hono`), `@hono/node-server` | MIT |
| hls.js (web player) | Apache-2.0 |
| dash.js (web player) | BSD-3-Clause |
| ipaddr.js | MIT |
| MQTT.js (`mqtt`, Home Assistant add-on) | MIT |
| FFmpeg, [Raspberry Pi version](https://github.com/jc-kynesim/rpi-ffmpeg), with x264 (Home Assistant add-on on aarch64; built by `tools/ffmpeg-rpi`) | GPL-3.0 |

Development tools (TypeScript, tsx, yaml, @types/node) are not shipped.

## Data and services

- **TMDB.** This product uses the TMDB API but is not endorsed or certified by TMDB. Metadata and images come from [The Movie Database](https://www.themoviedb.org). The TMDB logo is a trademark of TMDB.
- **Cinemeta.** Without a TMDB token, metadata and episode lists come from the public Cinemeta service.
