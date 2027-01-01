---
description: Run Provon as one Node process with Docker Compose, docker run, the release installer, or from source — ports, storage paths, reverse proxy, verification, and troubleshooting.
updated: 2026-12-19
---

# Self-host Provon with Node

One process serves the Workbench, API, OTLP ingest, and background loops on a VM, bare-metal
host, or container platform. Read [Architecture](./architecture.md) before adding replicas:
default queues and runtime state are local to one data directory.

```mermaid
flowchart LR
  Client["Browser · agents · OTel"] --> TLS["TLS reverse proxy"]
  TLS --> Proc["provon node-server :3000"]
  Proc --> DB["meta · metering · jobs · gateway<br/>libSQL files"]
  Proc --> Duck["telemetry.duckdb"]
  Proc --> Files["blobs/ + runtime state"]
  Proc --> Loops["Queues + background loops"]
```

## Prerequisites

- Node.js 22+ and pnpm 10 for source deploys; Docker for container deploys.
- A durable filesystem for metadata, telemetry, blobs, and queue state.
- An HTTPS reverse proxy or platform load balancer for public traffic.
- Outbound access to enabled model providers, identity providers, and connectors.
- A stable `PROVON_AUTH_SECRET` of at least 32 random bytes.

> [!NOTE]
> Size storage from expected trace volume and payload capture policy, not metadata size. Prompt
> bodies, tool results, attachments, and retained raw OTLP payloads usually dominate growth.

## Choose a deployment method

<Tabs group="node-deploy">

<Tab label="Docker">

#### Docker Compose (recommended)

The repository ships `docker-compose.yml`. It builds the image from the checkout (or pulls
`ghcr.io/provon/provon:${PROVON_VERSION:-latest}`), pins all six storage locations to the
`provon-data` volume, maps the host port to loopback, and inherits the image healthcheck.

```bash
# Optional for local evaluation: compose ships a loopback-only dev secret.
# Beyond localhost, create .env with a real secret and origins:
printf 'PROVON_AUTH_SECRET=%s\n' "$(openssl rand -base64 32)" > .env
cat >> .env <<'EOF'
PROVON_AUTH_ORIGIN=https://provon.example.com
PROVON_WORKBENCH_ORIGINS=https://provon.example.com
PROVON_TRUST_PROXY_HEADERS=true
EOF

docker compose up -d --build
docker compose logs -f provon
```

Open `http://127.0.0.1:3000`. The host bind and port are configurable with
`PROVON_HTTP_BIND` (default `127.0.0.1`) and `PROVON_HTTP_PORT` (default `3000`); the
container always listens on `3000`. Back up the single `provon-data` volume together with
`PROVON_AUTH_SECRET`.

Release images are published for `linux/amd64` and `linux/arm64` as
`ghcr.io/provon/provon:<version>` and `:latest`.

</Tab>

<Tab label="docker run">

Build the image locally or pull a release tag:

```bash
docker build --target runtime -f services/node-server/Dockerfile -t provon:local .
# or: docker pull ghcr.io/provon/provon:0.1.0
docker volume create provon-data
export PROVON_AUTH_SECRET="$(openssl rand -base64 32)"
```

Start one instance on the durable volume. The image already pins these paths to `/data`;
passing them explicitly makes the deployment self-documenting:

```bash
docker run -d \
  --name provon \
  --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -v provon-data:/data \
  -e NODE_ENV=production \
  -e PROVON_AUTH_SECRET \
  -e PROVON_HTTP_HOST=0.0.0.0 \
  -e PROVON_HTTP_PORT=3000 \
  -e PROVON_META_DB_URL=libsql:/data/meta.db \
  -e PROVON_METERING_DB_URL=libsql:/data/metering.db \
  -e PROVON_JOBS_DB_URL=libsql:/data/jobs.db \
  -e PROVON_GATEWAY_DB_URL=libsql:/data/gateway.db \
  -e PROVON_TELEMETRY_DB_URL=duckdb:/data/telemetry.duckdb \
  -e PROVON_BLOBS_DIR=/data/blobs \
  -e PROVON_AUTH_ORIGIN=https://provon.example.com \
  -e PROVON_AUTH_TRUST_HOST=true \
  -e PROVON_WORKBENCH_ORIGINS=https://provon.example.com \
  provon:local
```

Keep the host port on loopback when a reverse proxy shares the host; on a container platform
expose port `3000` only through the platform ingress. The image runs as uid/gid `1001` — make
bind-mount directories writable by that identity. The Dockerfile defines a
`/healthz`-based `HEALTHCHECK` (30s interval, 3 retries).

</Tab>

<Tab label="Release installer">

The public installer for Linux and macOS downloads a release archive, extracts the CLI and
`provon-server`, ensures Node 22.11.0 under the prefix if needed, and writes a mode-`600` env
file with a random `PROVON_AUTH_SECRET`.

```bash
curl -fsSL https://provon.dev/install.sh | sh
source ~/.provon/env
~/.provon/bin/provon-server
```

Common flags: `--version`, `--prefix` (default `~/.provon`), `--data-dir`, `--daemon`
(systemd user unit or launchd agent), `--dry-run`, `-y`. With `--daemon` on Linux run
`loginctl enable-linger <user>` so the unit survives logout. Windows uses `install.ps1`.

The installer is documented in full, including options and the env layout, in
[Install Provon](../get-started/install.md).

</Tab>

<Tab label="From source">

```bash
pnpm install --frozen-lockfile
pnpm --filter @provon/node-server build
```

Set production configuration:

```bash
export NODE_ENV=production
export PROVON_AUTH_SECRET="$(openssl rand -base64 32)"
export PROVON_HTTP_HOST=127.0.0.1
export PROVON_HTTP_PORT=3000
export PROVON_META_DB_URL="libsql:/srv/provon/meta.db"
export PROVON_METERING_DB_URL="libsql:/srv/provon/metering.db"
export PROVON_JOBS_DB_URL="libsql:/srv/provon/jobs.db"
export PROVON_GATEWAY_DB_URL="libsql:/srv/provon/gateway.db"
export PROVON_TELEMETRY_DB_URL="duckdb:/srv/provon/telemetry.duckdb"
export PROVON_BLOBS_DIR="/srv/provon/blobs"
export PROVON_AUTH_ORIGIN="https://provon.example.com"
export PROVON_AUTH_TRUST_HOST=true
export PROVON_WORKBENCH_ORIGINS="https://provon.example.com"

pnpm --filter @provon/node-server start
```

Use a supervisor that restarts on failure, sends `SIGTERM` for graceful drain, captures
stdout/stderr, and runs **one active instance per data directory**. Migrations run before the
server listens; a migration failure stops startup instead of serving an old schema.

</Tab>

</Tabs>

## Telemetry storage choice

| Option                       | When to use                                          | Notes                                                                                                |
| ---------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Local DuckDB (`duckdb:` URL) | Simplest fully local deployment                      | Keep the file on local durable disk, not eventually-consistent network FS; one process owns the file |
| Remote libSQL for metadata   | Centralized metadata behind a managed SQLite service | Set the matching `*_DB_URL` and `*_DB_AUTH_TOKEN`; telemetry still uses local DuckDB                 |

Metadata, metering, jobs, and Gateway URLs must point at **distinct files** — the configuration
loader rejects shared URLs. Move to [Cloudflare](./cloudflare.md) when telemetry needs shared
object storage or independent scaling.

## Reverse proxy and TLS

Keep Workbench, API, and OTLP on one public origin:

```text
https://provon.example.com/
https://provon.example.com/auth/*
https://provon.example.com/v1/*
```

The proxy terminates HTTPS, preserves request bodies and streaming responses, allows an OTLP
body ceiling of at least `PROVON_OTLP_MAX_BYTES` (default 10 MiB), and uses long timeouts for
model responses. A minimal nginx starting point:

```nginx
server {
  listen 443 ssl;
  server_name provon.example.com;
  # ssl_certificate / ssl_certificate_key ...

  client_max_body_size 12m;
  proxy_read_timeout 600s;
  proxy_buffering off;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Port 443;
  }
}
```

Forwarded-header rules on Node:

- set `PROVON_TRUST_PROXY_HEADERS=true` only when a trusted proxy overwrites
  `X-Forwarded-Proto/Host/Port`; otherwise client-supplied forwarded headers are stripped;
- `PROVON_AUTH_TRUST_HOST=true` follows the same trust decision (it is enabled automatically
  when the bind host is loopback and no explicit value is set);
- `PROVON_AUTH_ORIGIN` must be the exact public origin; `PROVON_WORKBENCH_ORIGINS` lists exact
  browser origins — no wildcards.

Sign-in and Connector OAuth callbacks use the public origin:

```text
https://provon.example.com/auth/callback/github
https://provon.example.com/auth/callback/google
https://provon.example.com/v1/integrations/github/callback
```

## Verify the deployment

```bash
curl --fail --silent https://provon.example.com/healthz
```

The JSON response includes `status`, `version`, and `deploymentTarget`. It proves the HTTP
runtime is alive — not that every dependency works. Then verify the product path:

<Steps>
  <Step title="Sign in and create a project">
    Create an organization, project, and organization API key (or a project-scoped key).
  </Step>
  <Step title="Send evidence">
    Post one OTLP trace and confirm it appears in the Dashboard Sessions list.
  </Step>
  <Step title="Exercise a decision">
    Evaluate one tool call with an SDK or hook and confirm the returned decision.
  </Step>
  <Step title="Read guides context">
    Call `GET /v1/projects/:projectId/guides/context` (or `GET /v1/guides/context` with an API key)
    and confirm the enabled guides render.
  </Step>
  <Step title="Check durability">
    Restart and confirm metadata, telemetry, blobs, and pending work survive.
  </Step>
</Steps>

Request examples: [Quickstart](../get-started/quickstart.md) and
[SDKs](../connect/sdks.md).

## Troubleshooting

| Symptom                            | Check                                                                             | Action                                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Container exits immediately        | `PROVON_AUTH_SECRET` missing in production; data dir not writable by uid/gid 1001 | Provide the secret; chown the volume or bind mount                                            |
| Callback uses `http` or wrong host | Origin mismatch; forwarded headers untrusted                                      | Set the exact HTTPS origin and `PROVON_TRUST_PROXY_HEADERS=true` behind a trusted proxy       |
| DuckDB errors or file locking      | Two processes on one file; file on network FS                                     | Keep one owner; move the file to local durable disk                                           |
| Startup stops on migration error   | New code against an incompatible older schema                                     | Restore the pre-upgrade backup and run the matching release — see [Upgrading](./upgrading.md) |
| OTLP `2xx` but no trace            | Background ingest lag or writer error                                             | Inspect `[ingest-worker]` logs and queue state — [Operations](./operations.md)                |
| Port 3000 already in use           | Host port conflict                                                                | Set `PROVON_HTTP_PORT` (source/installer) or compose `PROVON_HTTP_PORT` for the host mapping  |

More symptoms: [troubleshooting](../get-started/troubleshooting.md).

## Scale and availability

Prefer one active process with a host/restart policy, all local state on durable storage, and
back up metadata, telemetry, blobs, and runtime state as one recovery set. More default Node
replicas create independent queues and schedulers. When one process no longer meets availability
or throughput goals, move to shared adapters or the [Cloudflare runtime](./cloudflare.md).
