# ManQI container image (ARCHITECTURE §14): one Node.js process serving API + SPA.
# Built by `docker compose up -d --build`; the database runs in its own `postgres` container.

# ── Build the SPA ───────────────────────────────────────────────
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts vite.sw.config.ts tsconfig.json components.json ./
COPY public ./public
COPY src ./src
RUN npm run build:web

# ── Runtime ─────────────────────────────────────────────────────
FROM node:26-slim

# pg_dump for the automatic backups (§6.4) must match PostgreSQL 18, which Debian does not
# ship yet: add the PostgreSQL project's apt repository (PGDG) with Debian's own helper.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates postgresql-common \
  && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
  && apt-get install -y --no-install-recommends postgresql-client-18 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# The server runs its TypeScript directly (Node type stripping); no server build step.
COPY src/server ./src/server
COPY src/shared ./src/shared
COPY --from=build /app/dist/web ./dist/web

# Uploaded files and backups. Owned by the unprivileged `node` user the app runs as.
RUN mkdir /data && chown node:node /data
VOLUME /data

ENV MANQI_DATA_DIR=/data \
    MANQI_PORT=3000 \
    MANQI_PG_DUMP=/usr/lib/postgresql/18/bin/pg_dump

USER node
EXPOSE 3000

# Liveness only; readiness (/health/ready) is for load balancers and monitoring.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.MANQI_PORT + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "src/server/main.ts"]
