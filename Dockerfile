# syntax=docker/dockerfile:1

FROM node:20-bookworm-slim AS build
WORKDIR /app

# Native deps for sharp and better-sqlite3
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
COPY tsconfig.json ./
RUN npm ci

COPY src ./src
COPY assets ./assets

RUN npm run build
RUN npm prune --omit=dev

FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# Writable dirs for persistent data
RUN mkdir -p /app/badges /app/data

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY assets ./assets

# Default DB path (can be overridden)
ENV DB_PATH=/app/data/poker.sqlite

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s CMD node -e "process.exit(0)" || exit 1

CMD ["node", "dist/index.js"]

