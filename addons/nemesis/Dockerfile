FROM node:24-alpine

WORKDIR /app

# openssl makes the self-signed certificate for remote access when no
# Let's Encrypt / DuckDNS certificate is available in /ssl.
RUN apk add --no-cache openssl ffmpeg

# Raspberry Pi 5 hardware HEVC decoding needs its own FFmpeg build (tools/ffmpeg-rpi in the repository).
# Alpine's FFmpeg stays for everything else and as the fallback.
RUN if [ "$(uname -m)" = aarch64 ]; then \
      wget -q -O /tmp/ffmpeg-rpi.tar.gz https://github.com/jfle/Nemesis-Server/releases/download/ffmpeg-rpi-1/ffmpeg-rpi-aarch64.tar.gz \
      && echo "23cc3ba48e880ad05dfb7f24ba932a8a7a3eb291a1ebe2ac366f70273e8c9f1d  /tmp/ffmpeg-rpi.tar.gz" | sha256sum -c - \
      && tar -C /opt -xzf /tmp/ffmpeg-rpi.tar.gz && rm /tmp/ffmpeg-rpi.tar.gz \
      && /opt/ffmpeg-rpi/ffmpeg -version | head -n 1; \
    fi

COPY server/package.json server/package-lock.json ./
RUN npm ci

COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
COPY server/migrations ./migrations
COPY server/README.md ./README.md

COPY addon-entry.mjs integration.mjs config.yaml ./
COPY integration/nemesis_player ./integration/nemesis_player

RUN npm run build && npm prune --omit=dev

EXPOSE 8787 8788

CMD ["node", "addon-entry.mjs"]

