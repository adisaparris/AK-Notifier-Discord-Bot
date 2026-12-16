# AK Notifier: one container, one database file in /data.

FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
# The dashboard (Vite) builds into dist/dashboard; its icons come from the
# approved brand/avatar.svg.
COPY dashboard ./dashboard
COPY brand/avatar.svg ./brand/avatar.svg
# The cards use two or three weights of each font, as WOFF: the rest of the
# @fontsource files (about 190 MB) are deleted.
RUN npm run build && npm prune --omit=dev --no-audit --no-fund \
 && node dist/cli/prune-fonts.js

FROM node:24-trixie-slim
ENV NODE_ENV=production \
    DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY assets ./assets
COPY fixtures ./fixtures
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]

# Healthy while the bot keeps writing its heartbeat to the database.
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --start-interval=5s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]

CMD ["node", "dist/index.js"]
