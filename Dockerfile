FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    DATABASE_URL=/data/taktis.db \
    FILES_DIR=/data/files \
    LICENSE_PATH=/data/license.json

RUN groupadd --system --gid 10001 taktis \
 && useradd --system --uid 10001 --gid taktis --home-dir /app --shell /usr/sbin/nologin taktis \
 && mkdir -p /data/files \
 && chown -R 10001:10001 /app /data

COPY --from=builder --chown=10001:10001 /app/.next/standalone ./
COPY --from=builder --chown=10001:10001 /app/.next/static ./.next/static
COPY --from=builder --chown=10001:10001 /app/public ./public
COPY --from=builder --chown=10001:10001 /app/drizzle ./drizzle
COPY --from=builder --chown=10001:10001 /app/scripts ./scripts
COPY --from=builder --chown=10001:10001 /app/src ./src
COPY --from=builder --chown=10001:10001 /app/tsconfig.json ./
COPY --from=builder --chown=10001:10001 /app/package.json ./
# Full dependency tree so tsx can run scripts/migrate.ts at startup.
COPY --from=deps --chown=10001:10001 /app/node_modules ./node_modules

USER 10001:10001
EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "node --import tsx scripts/migrate.ts && node server.js"]
