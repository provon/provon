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
ENV PROVON_META_DB_URL=libsql:/data/provon.db
ENV PROVON_METERING_DB_URL=libsql:/data/metering.db
WORKDIR /app
RUN groupadd --system --gid 1001 provon \
  && useradd --system --uid 1001 --gid provon --home-dir /app provon \
  && mkdir -p /data \
  && chown -R provon:provon /app /data
COPY --from=build --chown=provon:provon /prod/node-server ./
USER provon
EXPOSE 3000
CMD ["node", "dist/bin.js"]
