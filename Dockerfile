# syntax=docker/dockerfile:1

# Debian, not Alpine: the Minecraft server is built for glibc. amd64 only, like the server.
# Not just node:24: a cached older image has outdated time zones (24.24 knows that Manitoba stays
# on UTC-5 since October 2026), and scheduled restarts would be an hour off.
FROM node:24.24-trixie-slim AS base
WORKDIR /app

# ---- Build: install workspace deps, build the web app and bundle the server ------------
FROM base AS build
# Manifests first, so the dependency layer stays cached until a package.json changes.
COPY package.json package-lock.json .npmrc ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build

# ---- Runtime deps: only the native modules the bundle leaves external ------------------
FROM base AS runtime-deps
COPY --from=build /app/apps/server/dist/package.json ./
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund \
 && rm -rf node_modules/better-sqlite3/deps node_modules/better-sqlite3/src node_modules/node-addon-api \
 && find node_modules/better-sqlite3/prebuilds -type f ! -name 'linux-x64*' -delete

# ---- Runtime ---------------------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8092 \
    DATA_DIR=/data \
    PUID=1000 \
    PGID=1000
# curl brings the libcurl the Minecraft server loads (without it, players can't sign in).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl tzdata \
 && rm -rf /var/lib/apt/lists/*
COPY --from=runtime-deps /app/node_modules ./node_modules
# index.js (bundled server), drizzle/ (migrations), public/ (web app), package.json
COPY --from=build /app/apps/server/dist ./
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/bedrock-entrypoint
VOLUME ["/data"]
# Web UI, joining (TCP) and game traffic (UDP), LAN discovery. For information: use host networking.
EXPOSE 8092/tcp 19132/tcp 19132/udp 7551/udp
# The app's health: a stopped Minecraft server is fine, it is stopped on purpose.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" > /dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/bedrock-entrypoint"]
CMD ["node", "index.js"]
