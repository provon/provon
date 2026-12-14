ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY services ./services
COPY cli ./cli
RUN pnpm install --frozen-lockfile


FROM deps AS build
RUN pnpm --filter @provon/node-server... build \
  && pnpm --filter @provon/cli... build \
  && pnpm --filter @provon/app build
RUN pnpm --filter @provon/node-server deploy --legacy --prod /prod/node-server

FROM node:${NODE_VERSION}-slim AS runtime
ENV NODE_ENV=production
ENV PROVON_HTTP_HOST=0.0.0.0
ENV PROVON_HTTP_PORT=3000
# Pin every persistent store to the mounted /data volume. The code defaults to
# relative .provon/... paths under /app, which live in the container writable
# layer and would be lost when the container is recreated.
ENV PROVON_META_DB_URL=libsql:/data/meta.db
ENV PROVON_METERING_DB_URL=libsql:/data/metering.db
ENV PROVON_JOBS_DB_URL=libsql:/data/jobs.db
ENV PROVON_GATEWAY_DB_URL=libsql:/data/gateway.db
ENV PROVON_TELEMETRY_DB_URL=duckdb:/data/telemetry.duckdb
ENV PROVON_BLOBS_DIR=/data/blobs
WORKDIR /app
RUN groupadd --system --gid 1001 provon \
  && useradd --system --uid 1001 --gid provon --home-dir /app provon \
  && mkdir -p /data/blobs \
  && chown -R provon:provon /app /data
COPY --from=build --chown=provon:provon /prod/node-server ./
USER provon
EXPOSE 3000
# node:22-slim has neither curl nor wget; use the bundled Node fetch for health.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/bin.js"]
