---
description: Complete reference for Provon self-hosting configuration — every Node environment variable, Cloudflare Worker binding and var, OAuth and connector credentials, retention and tuning defaults.
updated: 2026-12-19
---

# Self-hosting configuration

Configure Provon with environment variables on Node and Worker bindings/vars on Cloudflare.
Keep non-secret coordinates in version control, secrets in a secret manager, and use the same
variable names across staging and production. The checked-in `wrangler.*.example.toml` files are
the binding contract for Cloudflare.

## Critical secret

`PROVON_AUTH_SECRET` signs authentication state and sessions and derives the key material
that encrypts stored OAuth tokens, provider credentials, and Connector secrets.

- **Node production:** required. A missing value stops startup with `Missing required config:
PROVON_AUTH_SECRET`. The legacy `AUTH_SECRET` name is **not** read; the installer also refuses
  to generate a replacement when it finds a legacy `AUTH_SECRET` line.
- **Node development (`NODE_ENV=development`):** if unset, the server generates a random
  32-byte secret and persists it at `<data-dir>/secrets/runtime-auth-secret` (directory mode
  `700`, file mode `600`), where `<data-dir>` is the parent of `PROVON_BLOBS_DIR`.
- **Cloudflare:** every Worker with sessions or encrypted credentials binds it directly; the
  Warehouse Worker does not (it uses `PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN`).

Generate at least 32 random bytes:

```bash
openssl rand -base64 32
```

It must be identical across every runtime that reads the same metadata store.

> [!WARNING]
> Store and back up `PROVON_AUTH_SECRET` as encryption key material, separately from encrypted
> data backups. Replacing it invalidates sessions and can make existing encrypted credentials
> unreadable; rotate it only with a documented credential re-encryption and reauthorization plan.

## Public origin and HTTP

| Variable                     | Runtime | Default                                   | Purpose                                                                   |
| ---------------------------- | ------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| `PROVON_HTTP_HOST`           | Node    | `127.0.0.1` (Docker image sets `0.0.0.0`) | Bind address                                                              |
| `PROVON_HTTP_PORT`           | Node    | `3000`                                    | Listen port                                                               |
| `PROVON_SERVE_WORKBENCH`     | Node    | enabled                                   | Set `0` for an intentional API-only host                                  |
| `PROVON_TRUST_PROXY_HEADERS` | Node    | `false`                                   | Accept proxy-written `X-Forwarded-Proto/Host/Port`; otherwise strip them  |
| `PROVON_AUTH_ORIGIN`         | Both    | —                                         | Exact public origin for OAuth callbacks                                   |
| `PROVON_WORKBENCH_ORIGINS`   | Both    | —                                         | Comma-separated exact browser origins allowed to call the API             |
| `PROVON_AUTH_COOKIE_DOMAIN`  | Both    | —                                         | Shared parent cookie domain for split subdomains (a leading dot is added) |
| `PROVON_AUTH_TRUST_HOST`     | Both    | auto in development / loopback            | Trust the forwarded host behind a trusted proxy when `true`               |
| `PROVON_VERSION`             | Both    | `0.0.1` in code; templates set `0.1.0`    | Version reported by `/healthz`                                            |

<Tabs group="origins">

<Tab label="Node · same origin (.env)">

```bash
PROVON_AUTH_ORIGIN=https://provon.example.com
PROVON_WORKBENCH_ORIGINS=https://provon.example.com
PROVON_TRUST_PROXY_HEADERS=true
PROVON_AUTH_TRUST_HOST=true
```

</Tab>

<Tab label="Cloudflare · split origins ([vars])">

```toml
PROVON_AUTH_ORIGIN = "https://api.provon.example"
PROVON_WORKBENCH_ORIGINS = "https://app.provon.example"
PROVON_AUTH_COOKIE_DOMAIN = ".provon.example"
PROVON_AUTH_TRUST_HOST = "true"
```

</Tab>

</Tabs>

Only trust forwarded hosts when the ingress removes client-supplied forwarding headers and
writes its own. Forwarded origins that do not match `PROVON_AUTH_ORIGIN` are ignored.

## Node storage

| Variable                            | Default                                | Purpose                                                              |
| ----------------------------------- | -------------------------------------- | -------------------------------------------------------------------- |
| `PROVON_META_DB_URL`                | `libsql:.provon/data/meta.db`          | Metadata database URL                                                |
| `PROVON_META_DB_AUTH_TOKEN`         | none                                   | Remote metadata libSQL token                                         |
| `PROVON_METERING_DB_URL`            | `libsql:.provon/data/metering.db`      | Usage accumulators, receipts, pending delivery                       |
| `PROVON_METERING_DB_AUTH_TOKEN`     | none                                   | Remote metering libSQL token                                         |
| `PROVON_JOBS_DB_URL`                | `libsql:.provon/data/jobs.db`          | Background job queue database                                        |
| `PROVON_JOBS_DB_AUTH_TOKEN`         | none                                   | Remote jobs libSQL token                                             |
| `PROVON_GATEWAY_DB_URL`             | `libsql:.provon/data/gateway.db`       | Gateway rate-limit windows and reservations                          |
| `PROVON_GATEWAY_DB_AUTH_TOKEN`      | none                                   | Remote Gateway libSQL token                                          |
| `PROVON_TELEMETRY_DB_URL`           | `duckdb:.provon/data/telemetry.duckdb` | Telemetry DuckDB path (`duckdb:` scheme only)                        |
| `PROVON_TELEMETRY_READ_CONNECTIONS` | `min(4, CPU parallelism)`              | Concurrent DuckDB read connections per database                      |
| `PROVON_TELEMETRY_TENANT_ISOLATION` | `organization`                         | `organization`/`org` isolates per org; `shared` relaxes the boundary |
| `PROVON_BLOBS_DIR`                  | `.provon/blobs`                        | Blobs, staged payloads, and the parent runtime-state root            |

The four libSQL URLs must be distinct files — sharing one is rejected at startup. The parent of
`PROVON_BLOBS_DIR` also holds runtime state (including the development secret file): mount and
back up the whole data directory, not only visible blobs.

### Metering and usage replay

| Variable                               | Default                | Purpose                                                                  |
| -------------------------------------- | ---------------------- | ------------------------------------------------------------------------ |
| `PROVON_USAGE_REPLAY_WINDOW_MS`        | `7776000000` (90 days) | Incremental admission window from fact occurrence; cannot exceed 90 days |
| `PROVON_USAGE_MAINTENANCE_INTERVAL_MS` | `60000`                | Recovery and receipt-pruning interval; also runs at startup              |

Delivered receipts retain identity for the full 90-day horizon; pending deliveries are never
pruned.

## Cloudflare telemetry and bindings

| Variable or binding                                                                                      | Workers                                                | Purpose                                                                         |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `PROVON_TELEMETRY_BACKEND` (var)                                                                         | API, MCP, OTLP, Pipeline, Diagnostics, Maintenance     | Must be `cloudflare-basin-sql`                                                  |
| `PROVON_TELEMETRY_QUERY_SOURCE` (var)                                                                    | readers                                                | `summaries` (default) or `append-only-spans`                                    |
| `PROVON_TELEMETRY_PAYLOAD_RETENTION` (var)                                                               | writers/readers                                        | `all` (default) or `projected-only`                                             |
| `PROVON_BASIN_SQL_ACCOUNT_ID` (var)                                                                      | readers                                                | Account containing telemetry                                                    |
| `PROVON_BASIN_SQL_BUCKET` (var)                                                                          | readers                                                | Basin Catalog-enabled telemetry bucket                                          |
| `PROVON_BASIN_SQL_NAMESPACE` (var)                                                                       | readers                                                | Base Basin SQL namespace                                                        |
| `PROVON_BASIN_SQL_TOKEN` (secret)                                                                        | readers only                                           | Basin SQL API token                                                             |
| `PROVON_BASIN_SQL_API_BASE_URL` (var, optional)                                                          | readers                                                | Override Basin SQL API endpoint                                                 |
| `PROVON_TELEMETRY_TRACE_SUMMARIES_TABLE` (var, optional)                                                 | readers                                                | Override summaries table name                                                   |
| `PROVON_BASIN_CATALOG_URI` (var)                                                                         | Warehouse                                              | Iceberg REST catalog URI                                                        |
| `PROVON_BASIN_CATALOG_WAREHOUSE` (var)                                                                   | Warehouse                                              | Basin Catalog warehouse name                                                    |
| `PROVON_BASIN_CATALOG_TOKEN` (secret)                                                                    | Warehouse only                                         | Read-write catalog token                                                        |
| `PROVON_R2_OBJECT_REGION` (var)                                                                          | Warehouse                                              | R2 region coordinate (template: `auto`)                                         |
| `PROVON_R2_OBJECT_ENDPOINT` (var)                                                                        | Warehouse                                              | Account R2 endpoint                                                             |
| `PROVON_BLOB_BUCKET` (R2 binding)                                                                        | API, Gateway, OTLP, Pipeline, Diagnostics, Maintenance | Staging and blobs                                                               |
| `PROVON_META_DB` (D1 binding)                                                                            | all except Warehouse                                   | Metadata database                                                               |
| `PROVON_METERING_DB` (D1 binding)                                                                        | API, Pipeline, Diagnostics, Maintenance                | Usage aggregates                                                                |
| `PROVON_GATEWAY_CACHE` (KV binding)                                                                      | Gateway                                                | Provider/gateway cache                                                          |
| `PROVON_TELEMETRY_WAREHOUSE_EXECUTOR` (service binding)                                                  | API, MCP, OTLP, Pipeline, Diagnostics, Maintenance     | Internal Iceberg mutation entrypoint                                            |
| `PROVON_GATEWAY_RUNTIME` (service binding)                                                               | API, Diagnostics; optional MCP/Pipeline                | `GatewayRuntimeEntrypoint` model runtime                                        |
| `PROVON_MCP` (service binding)                                                                           | API                                                    | `McpRuntimeEntrypoint`                                                          |
| `PROVON_DIAGNOSTICS_COORDINATOR` (DO binding)                                                            | API (remote), Pipeline (remote), Diagnostics (local)   | Coordinator durable object                                                      |
| `PROVON_GATEWAY_USAGE_STATE` / `PROVON_GATEWAY_TARGET_STATE` (DO)                                        | Gateway                                                | Usage and target state                                                          |
| `PROVON_MCP_RUNTIME_STATE` (DO)                                                                          | MCP                                                    | Session snapshots and fixed-window rate limiting                                |
| `PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_CONTAINER` (DO/Container)                                           | Warehouse                                              | Shard executor container                                                        |
| `PROVON_INGEST_QUEUE` / `PROVON_TELEMETRY_SUMMARY_QUEUE` / `PROVON_GATEWAY_TELEMETRY_QUEUE` (queues)     | producers/consumers per matrix                         | Primary queues                                                                  |
| `PROVON_INGEST_DLQ` / `PROVON_TELEMETRY_SUMMARY_DLQ` / `PROVON_GATEWAY_TELEMETRY_DLQ` (queues, optional) | Pipeline                                               | Dead letters; absent → R2 exhaustion manifest                                   |
| `PROVON_DIAGNOSTICS_QUEUE` (queue)                                                                       | Diagnostics                                            | Diagnosis tasks                                                                 |
| `PROVON_TELEMETRY_QUEUE_NAMES` (var)                                                                     | Pipeline                                               | JSON role→queue mapping (`ingest`, `gateway-telemetry`, `telemetry-summary`)    |
| `PROVON_AUTH_IDENTITY_RATE_LIMITER` / `PROVON_AUTH_CLIENT_RATE_LIMITER` (rate-limit bindings)            | API                                                    | Login and client rate limits (template: 6/min and 60/min)                       |
| `PROVON_SEND_EMAIL` (email binding) + `PROVON_EMAIL_FROM` (var, optional)                                | API                                                    | Transactional email                                                             |
| `PROVON_APP_URL` (var)                                                                                   | API                                                    | Public Workbench URL                                                            |
| `PROVON_MCP_PUBLIC_ORIGINS` (var, optional)                                                              | MCP                                                    | Comma-separated MCP origins for DNS-rebinding protection; unset → loopback only |
| `PROVON_WEBHOOK_ALLOW_PRIVATE_URLS` (var, optional)                                                      | API/Maintenance                                        | `true` permits private webhook destinations; default public https-only          |

`PROVON_TELEMETRY_QUERY_SOURCE=summaries` requires the summary queue binding on writer
deployments. `projected-only` drops raw payload fields at the write boundary; choose it only
when projected evidence suffices for investigation and diagnosis.

## Sign-in providers

Email/password stays available when no social provider is configured. A social provider is
enabled only when both client ID and secret are present.

| Provider        | Required variables                                                                                 | Optional                           |
| --------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------- |
| GitHub          | `AUTH_GITHUB_CLIENT_ID`, `AUTH_GITHUB_CLIENT_SECRET`                                               | —                                  |
| Google          | `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET`                                               | —                                  |
| Apple           | `AUTH_APPLE_CLIENT_ID`, `AUTH_APPLE_CLIENT_SECRET`                                                 | `AUTH_APPLE_ALLOW_ACCOUNT_LINKING` |
| Enterprise OIDC | `AUTH_OIDC_CLIENT_ID`, `AUTH_OIDC_CLIENT_SECRET`, and `AUTH_OIDC_ISSUER` or `AUTH_OIDC_WELL_KNOWN` | see below                          |

Callbacks:

```text
https://<api-origin>/auth/callback/github
https://<api-origin>/auth/callback/google
https://<api-origin>/auth/callback/apple
https://<api-origin>/auth/callback/enterprise-oidc
```

OIDC optional controls: `AUTH_OIDC_NAME` (default `Enterprise SSO`), `AUTH_OIDC_SCOPE`
(default `openid email profile`), `AUTH_OIDC_TOKEN_ENDPOINT_AUTH_METHOD`,
`AUTH_OIDC_ALLOW_ACCOUNT_LINKING`, and `AUTH_OIDC_EMAIL_TRUST_POLICY`. The default policy
`verified_claim` requires `email_verified=true`; use `trusted_provider` only when the IdP
contract guarantees email ownership.

Google and GitHub identities require verified provider email claims. Link another identity only
from authenticated **Settings → Security → Sign-in methods**; anonymous email linking is not
supported.

## Connector OAuth

Login OAuth and Connector OAuth are separate applications. Connector credentials use the
`*_INTEGRATION_*` prefix.

| Connector | Required variables                                                 | Scope override              |
| --------- | ------------------------------------------------------------------ | --------------------------- |
| GitHub    | `GITHUB_INTEGRATION_CLIENT_ID`, `GITHUB_INTEGRATION_CLIENT_SECRET` | `GITHUB_INTEGRATION_SCOPES` |
| GitLab    | `GITLAB_INTEGRATION_CLIENT_ID`, `GITLAB_INTEGRATION_CLIENT_SECRET` | `GITLAB_INTEGRATION_SCOPES` |
| Jira      | `JIRA_INTEGRATION_CLIENT_ID`, `JIRA_INTEGRATION_CLIENT_SECRET`     | `JIRA_INTEGRATION_SCOPES`   |
| Linear    | `LINEAR_INTEGRATION_CLIENT_ID`, `LINEAR_INTEGRATION_CLIENT_SECRET` | `LINEAR_INTEGRATION_SCOPES` |

Callbacks:

```text
https://<api-origin>/v1/integrations/github/callback
https://<api-origin>/v1/integrations/gitlab/callback
https://<api-origin>/v1/integrations/jira/callback
https://<api-origin>/v1/integrations/linear/callback
```

Default scopes and project setup: [Repair handoff](../findings/repair-handoff.md).

## Advanced tuning reference

Defaults suit development and moderate workloads. Tune only from measured body sizes, queue
lag, write latency, and dependency limits. Setting an interval to `0` disables that loop only
where the implementation accepts a non-negative interval; disabling a loop means assigning its
responsibility to another runtime.

<Accordion>

<AccordionItem label="OTLP ingest and flush limits (Node and Worker vars)">

| Variable                            | Default                                                  | Purpose                                   |
| ----------------------------------- | -------------------------------------------------------- | ----------------------------------------- |
| `PROVON_OTLP_MAX_BYTES`             | `10485760` (10 MiB)                                      | Decoded HTTP payload ceiling              |
| `PROVON_OTLP_MAX_BATCH_BYTES`       | `16777216` (16 MiB)                                      | Soft bytes claimed per ingest tick        |
| `PROVON_OTLP_MAX_JOB_BYTES`         | `16777216`                                               | Hard ceiling for one staged job           |
| `PROVON_OTLP_WORKER_INTERVAL_MS`    | `250`                                                    | Node ingest worker interval; `0` disables |
| `PROVON_OTLP_WORKER_BATCH_SIZE`     | `50`                                                     | Jobs claimed per Node tick                |
| `PROVON_OTLP_WORKER_LOCK_MS`        | `60000`                                                  | Ingest claim lease                        |
| `PROVON_OTLP_FLUSH_MAX_ROWS`        | `2000`                                                   | Soft rows per write group                 |
| `PROVON_OTLP_FLUSH_MAX_BYTES`       | `8388608` (8 MiB Node; pipeline template uses `1048576`) | Soft bytes per write group                |
| `PROVON_OTLP_MAX_PENDING_JOBS`      | `10000`                                                  | Admission ceiling for queued ingest       |
| `PROVON_OTLP_CLEANUP_INTERVAL_MS`   | `3600000`                                                | Completed-job cleanup interval            |
| `PROVON_OTLP_CLEANUP_OLDER_THAN_MS` | `86400000`                                               | Completed-job age before cleanup          |

The Cloudflare pipeline template lowers `PROVON_OTLP_FLUSH_MAX_BYTES` to `1048576` because the
warehouse executor JSON body limit is 2 MiB.

</AccordionItem>

<AccordionItem label="Background loops (Node)">

| Variable                                               | Default          | Purpose                                                                |
| ------------------------------------------------------ | ---------------- | ---------------------------------------------------------------------- |
| `PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_INTERVAL_MS` | `5000`           | Summary materialization drain interval                                 |
| `PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_BATCH_SIZE`  | `1000`           | Items per drain                                                        |
| `PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_LOCK_MS`     | `60000`          | Materialization lease                                                  |
| `PROVON_DIAGNOSTICS_INTERVAL_MS`                       | `1000`           | Conversation-analysis / diagnostic Run interval                        |
| `PROVON_DIAGNOSTICS_BATCH_SIZE`                        | `100`            | Jobs claimed per tick                                                  |
| `PROVON_DIAGNOSTICS_LOCK_MS`                           | `300000`         | Diagnostic claim lease                                                 |
| `PROVON_FINDING_WORK_ITEM_SYNC_INTERVAL_MS`            | `300000`         | External work-item status sync                                         |
| `PROVON_WEBHOOK_DELIVERY_INTERVAL_MS`                  | `5000`           | Outbound webhook delivery interval                                     |
| `PROVON_WEBHOOK_DELIVERY_BATCH_SIZE`                   | `50`             | Webhooks claimed per tick                                              |
| `PROVON_META_STORE_MAINTENANCE_INTERVAL_MS`            | `21600000` (6 h) | Metadata maintenance interval (batch size fixed at 1000)               |
| `PROVON_GATEWAY_USAGE_RECONCILIATION_ENABLED`          | enabled          | Set `0`/`false`/`off`/`no` to disable stale-reservation reconciliation |
| `PROVON_GATEWAY_USAGE_RECONCILIATION_INTERVAL_MS`      | `60000`          | Reconciliation loop interval                                           |
| `PROVON_GATEWAY_USAGE_STALE_RESERVATION_MS`            | `600000`         | Reservation age threshold                                              |
| `PROVON_GATEWAY_USAGE_RECONCILIATION_BATCH_SIZE`       | `100`            | Reservations released per tick                                         |

</AccordionItem>

<AccordionItem label="Data retention (Node)">

Project retention policy selects what expires; these variables control the Node maintenance job.
Cloudflare runs the same retention logic inside the Maintenance Worker cron.

| Variable                                  | Default          | Purpose                                     |
| ----------------------------------------- | ---------------- | ------------------------------------------- |
| `PROVON_DATA_RETENTION_INTERVAL_MS`       | `21600000` (6 h) | Retention interval                          |
| `PROVON_DATA_RETENTION_BATCH_SIZE`        | `10`             | Projects or organizations per run           |
| `PROVON_DATA_RETENTION_DELETE_TIMEOUT_MS` | `60000`          | Delete timeout                              |
| `PROVON_DATA_RETENTION_MAX_RETRIES`       | `3`              | Retry count                                 |
| `PROVON_DATA_RETENTION_DELETE_MAX_FILES`  | `128`            | Iceberg files deleted per bounded operation |

</AccordionItem>

<AccordionItem label="Warehouse coalescing and catalog maintenance">

| Variable                                               | Default                 | Purpose                                                           |
| ------------------------------------------------------ | ----------------------- | ----------------------------------------------------------------- |
| `PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES`          | `256`                   | Per-container table runtimes retained in memory                   |
| `PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MS`        | `250`                   | Append coalescing window (template)                               |
| `PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_ROWS`  | `4000`                  | Coalesce row cap                                                  |
| `PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_BYTES` | `8388608`               | Coalesce byte cap                                                 |
| `PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN`            | —                       | Secret the Warehouse Worker uses to authenticate to its Container |
| `PROVON_OTLP_STAGING_TTL_DAYS`                         | `7`                     | R2 lifecycle for OTLP staging objects (maintenance script)        |
| `PROVON_GATEWAY_TELEMETRY_STAGING_TTL_DAYS`            | `7`                     | R2 lifecycle for Gateway staging objects                          |
| `PROVON_BASIN_CATALOG_SNAPSHOT_EXPIRATION_DAYS`        | `15` (minimum enforced) | Snapshot age before expiration                                    |
| `PROVON_BASIN_CATALOG_RETAIN_LAST_SNAPSHOTS`           | `10`                    | Snapshots retained                                                |
| `PROVON_BASIN_CATALOG_COMPACTION_TARGET_SIZE_MB`       | `64`                    | Allowed: 64, 128, 256, 512                                        |
| `PROVON_BLOB_BUCKET_NAME`                              | `provon-demo-blobs`     | Blob bucket name used by the maintenance script                   |

</AccordionItem>

<AccordionItem label="Workbench build-time variables (Pages)">

These are read at Pages build time, not per request:

| Variable                              | Purpose                                               |
| ------------------------------------- | ----------------------------------------------------- |
| `PROVON_API_ORIGIN`                   | API origin the browser client calls                   |
| `PROVON_DASHBOARD_DEFAULT_TIME_RANGE` | Default dashboard time range                          |
| `PROVON_SIGN_IN_NOTICE`               | Optional notice shown on the sign-in page             |
| `PROVON_SIGN_IN_PREFILL`              | Optional prefilled sign-in identifier                 |
| `PROVON_HEAD_HTML`                    | Deployment-specific head tags injected into the shell |

</AccordionItem>

<AccordionItem label="Guardrail pseudonymization key (Node)">

For guardrail `redactionMode: 'pseudonymization'`, set a versioned HMAC key:

| Variable                                   | Default | Purpose                                                                              |
| ------------------------------------------ | ------- | ------------------------------------------------------------------------------------ |
| `PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY`    | unset   | HMAC secret; pseudonymization fails closed when an exchange selects it without a key |
| `PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY_ID` | `1`     | Key id matching `^[a-z0-9]{1,8}$`                                                    |

</AccordionItem>

</Accordion>

## Configuration review

> [!IMPORTANT]
> Before production: compare staging and production variable **names** without comparing secret
> values; confirm every runtime reading one metadata store shares the same
> `PROVON_AUTH_SECRET`; verify exact Workbench origins and public callback URLs; point storage
> paths or bindings at durable production resources; keep body, queue, and retention limits
> consistent across producers and consumers; restart or redeploy affected deployments after a
> shared secret or binding change; and record the configuration version with the application
> release.
