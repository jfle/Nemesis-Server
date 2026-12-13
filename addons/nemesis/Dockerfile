FROM node:24-alpine

WORKDIR /app

# openssl makes the self-signed certificate for remote access when no
# Let's Encrypt / DuckDNS certificate is available in /ssl.
RUN apk add --no-cache openssl ffmpeg

COPY server/package.json server/package-lock.json ./
RUN npm ci

COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
COPY server/migrations ./migrations
COPY server/README.md ./README.md

COPY addon-entry.mjs discovery.mjs integration.mjs config.yaml ./
COPY integration/nemesis_player ./integration/nemesis_player

RUN npm run build && npm prune --omit=dev

EXPOSE 8787 8788

CMD ["node", "addon-entry.mjs"]
