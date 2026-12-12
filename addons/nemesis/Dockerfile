FROM node:24-alpine

WORKDIR /app

COPY server/package.json server/package-lock.json ./
RUN npm ci

COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
COPY server/migrations ./migrations
COPY server/README.md ./README.md

COPY addon-entry.mjs ./

RUN npm run build && npm prune --omit=dev

EXPOSE 8787

CMD ["node", "addon-entry.mjs"]
