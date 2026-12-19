---
description: Deploy Provon into your own Cloudflare account — Pages, API/OTLP/Gateway/MCP Workers, Queues, D1, R2, KV, Basin SQL/Catalog, Durable Objects, and the warehouse Container.
updated: 2026-12-19
---

# Self-host Provon on Cloudflare

Deploy Provon into your own Cloudflare account with independently scalable Workbench, API,
OTLP, telemetry pipeline, diagnostics, and maintenance deployments. This path replaces the Node
process and local files with Cloudflare primitives; it is not a front end for a hosted
management service.

## When to choose it

| Decision                                                      | Cloudflare runtime                                  |
| ------------------------------------------------------------- | --------------------------------------------------- |
| Workbench availability must not sit on the model-request path | Separate Pages and Workers                          |
| Ingest, summaries, and diagnostics scale independently        | Managed Queues with dedicated consumers             |
| Metadata and usage facts need managed SQL                     | Shared D1 databases                                 |
| Telemetry needs object storage with SQL reads                 | Basin Catalog / Iceberg plus Basin SQL              |
| You operate Cloudflare resources and a CI pipeline            | Wrangler configs, release commands, secret bindings |

```mermaid
flowchart TB
  subgraph Edge["Public origins"]
    Pages["Pages Workbench"]
    API["API Worker"]
    OTEL["OTLP Worker"]
    GW["Gateway Worker"]
    MCP["MCP Worker"]
  end
  subgraph Async["Queue and cron workers"]
    Pipe["Telemetry Pipeline"]
    Diag["Diagnostics"]
    Maint["Maintenance (cron)"]
  end
  subgraph Data["Managed state"]
    D1["Meta + metering D1"]
    R2["Blob + telemetry R2"]
    KV["Gateway cache KV"]
    Q["Queues + DLQs"]
    Basin["Basin Catalog / SQL"]
    WH["Warehouse Worker + Container"]
  end
  API --> D1
  API --> R2
  OTEL --> Q
  Q --> Pipe
  Q --> Diag
  Maint --> D1
  Maint --> WH
  Pipe --> WH
  Diag --> WH
  WH --> Basin
  GW --> KV
```

## Deployments and backing resources

| Deployment          | Config template                             | Responsibility                                               |
| ------------------- | ------------------------------------------- | ------------------------------------------------------------ |
| Workbench Pages     | `workbench/wrangler.example.toml`           | SvelteKit UI on Pages                                        |
| API Worker          | `wrangler.api.example.toml`                 | Identity, sessions, control API, telemetry reads             |
| Gateway Worker      | `wrangler.gateway.example.toml`             | Model routing, policy, guardrails, usage/target state        |
| MCP Worker          | `wrangler.mcp.example.toml`                 | Streamable-HTTP MCP ingress and hosted tool state            |
| OTLP Worker         | `wrangler.otel.example.toml`                | OTLP auth, validation, staging, queueing                     |
| Telemetry Pipeline  | `wrangler.telemetry-pipeline.example.toml`  | Ingest, gateway-telemetry, summary consumers                 |
| Diagnostics Worker  | `wrangler.diagnostics.example.toml`         | Queued diagnosis execution and coordinator state             |
| Maintenance Worker  | `wrangler.maintenance.example.toml`         | Cron retention, metadata maintenance, webhook/work-item sync |
| Warehouse Worker    | `wrangler.telemetry-warehouse.example.toml` | Deterministic shard routing for telemetry writes             |
| Warehouse Container | `Dockerfile.telemetry-warehouse`            | Iceberg append, snapshot replacement, retention              |

Templates use `provon-demo-*` names for the public demo profile. Rename them for your account
and keep demo/staging coordinates isolated; never reuse production resource IDs in demo configs.

## Requirements

- A Cloudflare account with Containers, Basin Catalog, and Basin SQL enabled.
- Node.js 22+, pnpm 10, and Wrangler 4 (the repo pins `wrangler@4.154.0`).
- Custom domains or routes for the Workbench, API, Gateway, MCP, and OTLP origins.
- API tokens for deployment, Basin SQL reads, and Basin Catalog mutations.
- A secret manager or CI secret store for Worker secrets.

```bash
pnpm exec wrangler --version
pnpm exec wrangler whoami
```

Product availability and limits change independently — confirm Containers, Data Catalog, and
Basin SQL are enabled before committing to this topology.

## Deployment flow

<Steps>
  <Step title="Plan and render configs">
    Run `pnpm release:plan`; fill real IDs in the ignored `resources.local.json`.
  </Step>
  <Step title="Provision resources">
    Use `pnpm release:resources` for exact commands, or create D1, KV, R2, queues, and Pages manually.
  </Step>
  <Step title="Wire bindings and origins">
    Keep neutral binding keys; set public origins and the queue-name mapping.
  </Step>
  <Step title="Set secrets">
    Push per-worker secret JSON with `pnpm release:secrets`.
  </Step>
  <Step title="Validate and initialize schema">
    Run `pnpm test:cf`, configure maintenance, then `pnpm release:db-init --remote`.
  </Step>
  <Step title="Build, publish, verify">
    `release:build`, `release:check`, `release:publish`, then probe every origin and the async path.
  </Step>
</Steps>

```mermaid
flowchart LR
  Plan["Plan configs"] --> Resources["Provision resources"]
  Resources --> Bind["Wire bindings"]
  Bind --> Secrets["Set secrets"]
  Secrets --> Validate["Validate + db-init"]
  Validate --> Publish["Build / check / publish"]
  Publish --> Verify["Verify request paths"]
```

## 1. Prepare Wrangler configs

The `.example.toml` files declare the binding topology and Pages build defaults:

```text
services/cloudflare/wrangler.api.example.toml
services/cloudflare/wrangler.gateway.example.toml
services/cloudflare/wrangler.mcp.example.toml
services/cloudflare/wrangler.otel.example.toml
services/cloudflare/wrangler.telemetry-pipeline.example.toml
services/cloudflare/wrangler.diagnostics.example.toml
services/cloudflare/wrangler.maintenance.example.toml
services/cloudflare/wrangler.telemetry-warehouse.example.toml
services/cloudflare/workbench/wrangler.example.toml
```

```bash
pnpm release:plan
```

Keep neutral binding keys unchanged; fill real IDs in the ignored `resources.local.json`. Only
`.example.toml` templates are versioned, including the public custom-domain routes, non-secret
Workbench build defaults, and every Worker var. Public origins derive from those routes and from
the Workbench URL declared in the API template.

The pipeline reads `PROVON_TELEMETRY_QUEUE_NAMES`, a JSON mapping with the `ingest`,
`gateway-telemetry`, and `telemetry-summary` roles. The release render derives it from the
pipeline's queue references; `resources.local.json` cannot override it, and missing, duplicate,
or unknown names fail closed. With a raw Wrangler template, keep the mapping equal to the
queue names in `queues.consumers`.

## 2. Provision storage and queues

`pnpm release:resources` prints the exact commands for the active profile and applies only
explicitly selected missing resources with `--apply --names`. The manual equivalents:

```bash
# Databases and cache
pnpm exec wrangler d1 create provon-demo-meta
pnpm exec wrangler d1 create provon-demo-metering
pnpm exec wrangler kv namespace create provon-demo-gateway-cache

# Buckets and catalog
pnpm exec wrangler r2 bucket create provon-demo-blobs
pnpm exec wrangler r2 bucket create provon-demo-telemetry
pnpm exec wrangler basin catalog enable provon-demo-telemetry

# Queues: three primary, three dead-letter, diagnostics
pnpm exec wrangler queues create provon-demo-ingest
pnpm exec wrangler queues create provon-demo-ingest-dlq
pnpm exec wrangler queues create provon-demo-telemetry-summary
pnpm exec wrangler queues create provon-demo-telemetry-summary-dlq
pnpm exec wrangler queues create provon-demo-gateway-telemetry
pnpm exec wrangler queues create provon-demo-gateway-telemetry-dlq
pnpm exec wrangler queues create provon-demo-diagnostics

# Pages
pnpm exec wrangler pages project create provon-demo-app --production-branch main
```

Record both D1 IDs, the KV namespace ID, the Basin Catalog URI and warehouse name, and the
account ID. Every worker shares the same meta D1 (API, Gateway, MCP, OTLP, pipeline,
diagnostics, maintenance); the metering D1 is shared by API, pipeline, diagnostics, and
maintenance. Do not create per-worker copies. The three DLQ bindings are optional in code —
without them, exhaustion records fall back to an R2 replay manifest — but the example templates
bind all three.

## 3. Bindings matrix

| Binding kind                            | API                     | Gateway                    | MCP                | OTLP                       | Pipeline                     | Diagnostics                   | Maintenance | Warehouse          |
| --------------------------------------- | ----------------------- | -------------------------- | ------------------ | -------------------------- | ---------------------------- | ----------------------------- | ----------- | ------------------ |
| Meta D1 `PROVON_META_DB`                | yes                     | yes                        | yes                | yes                        | yes                          | yes                           | yes         | —                  |
| Metering D1 `PROVON_METERING_DB`        | yes                     | —                          | —                  | —                          | yes                          | yes                           | yes         | —                  |
| Blob R2 `PROVON_BLOB_BUCKET`            | yes                     | yes                        | —                  | yes                        | yes                          | yes                           | yes         | —                  |
| Gateway cache KV `PROVON_GATEWAY_CACHE` | —                       | yes                        | —                  | —                          | —                            | —                             | —           | —                  |
| Queue producers/consumers               | —                       | gateway-telemetry producer | —                  | ingest + summary producers | 3 consumers; 3 DLQ producers | diagnostics producer/consumer | —           | —                  |
| Service bindings                        | Warehouse, Gateway, MCP | —                          | Gateway, Warehouse | Warehouse                  | Warehouse + optional Gateway | Warehouse + Gateway           | Warehouse   | —                  |
| Durable Objects                         | Coordinator (remote)    | Usage + target state       | Runtime state      | —                          | Coordinator (remote)         | Coordinator (local)           | —           | Executor container |

Worker-specific notes:

- **API:** both D1s and blob bucket; Basin SQL coordinates; warehouse executor,
  `GatewayRuntimeEntrypoint`, and `McpRuntimeEntrypoint` bindings; Workbench origins, cookie
  policy, and the two rate-limiter bindings.
- **Gateway:** meta D1, cache KV, blob bucket, gateway-telemetry producer; preserve
  `GatewayUsageStateDurableObject` and `GatewayTargetStateDurableObject` migrations. API and
  diagnostics reach it over `PROVON_GATEWAY_RUNTIME`.
- **MCP:** meta D1 and `McpRuntimeStateDurableObject`; optional Gateway runtime for internal
  model review; API reaches it over `PROVON_MCP`.
- **OTLP:** meta D1, blob bucket, ingest/summary producers, warehouse service; same Basin SQL
  coordinates as readers.
- **Pipeline:** both D1s, blob bucket, three consumers, DLQ producers, warehouse service;
  optional Gateway binding enables inline memory extraction. It does not otherwise call models.
- **Diagnostics:** both D1s, diagnostics queue, local coordinator DO, Gateway and warehouse
  bindings; it needs the shared `PROVON_AUTH_SECRET` to sign Finding webhook events.
- **Maintenance:** both D1s, blob bucket, warehouse service, and crons
  `0 */6 * * *` and `*/1 * * * *`. API, Diagnostics, and Maintenance share
  `PROVON_AUTH_SECRET` so Maintenance can unseal webhook signing secrets created by API; set
  `PROVON_WEBHOOK_ALLOW_PRIVATE_URLS=true` only for guarded private-network deployments (the
  default is public https-only).
- **Warehouse:** the render derives `PROVON_BASIN_CATALOG_URI`,
  `PROVON_BASIN_CATALOG_WAREHOUSE`, and R2 coordinates from the account ID; set the catalog
  token, preserve the Container and executor DO bindings, and keep `workers_dev` disabled.

## 4. Configure public origins

A typical split-domain layout:

| Deployment | Example                          |
| ---------- | -------------------------------- |
| Workbench  | `https://app.provon.example`     |
| API        | `https://api.provon.example`     |
| OTLP       | `https://otel.provon.example`    |
| Gateway    | `https://gateway.provon.example` |
| MCP        | `https://mcp.provon.example`     |

API Worker variables:

```toml
[vars]
PROVON_AUTH_ORIGIN = "https://api.provon.example"
PROVON_AUTH_TRUST_HOST = "true"
PROVON_AUTH_COOKIE_DOMAIN = ".provon.example"
PROVON_WORKBENCH_ORIGINS = "https://app.provon.example"
```

Register sign-in and Connector OAuth callbacks on the public API origin:

```text
https://api.provon.example/auth/callback/github
https://api.provon.example/auth/callback/google
https://api.provon.example/v1/integrations/github/callback
```

Use exact browser origins in `PROVON_WORKBENCH_ORIGINS`; never `*` for a credentialed
Workbench. The Pages build receives the API origin from the API Worker's custom-domain route
(`PROVON_API_ORIGIN` in the Pages template).

## 5. Set secrets

Generate one stable `PROVON_AUTH_SECRET` and set it on every worker that reads sessions or
encrypted credentials — all except the Warehouse Worker, which authenticates to its container
with `PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN`. Keep per-worker JSON files outside version
control and push them with the release entrypoint:

```bash
pnpm release:secrets --only api --file secrets.api.json
pnpm release:secrets --only otel --file secrets.otel.json
pnpm release:secrets --only telemetry-pipeline --file secrets.telemetry-pipeline.json
pnpm release:secrets --only diagnostics --file secrets.diagnostics.json
pnpm release:secrets --only maintenance --file secrets.maintenance.json
pnpm release:secrets --only telemetry-warehouse --file secrets.telemetry-warehouse.json
```

Scoping rules:

- `PROVON_BASIN_SQL_TOKEN` goes only to telemetry readers; `PROVON_BASIN_CATALOG_TOKEN` only
  to the warehouse writer.
- Identity-provider and Connector secrets belong only to their consuming workers.
- The demo secret entrypoint rejects payment-provider and official-provider credential material.

Full variable and binding contract: [Configuration](./configuration.md).

## 6. Validate and deploy

```bash
pnpm test:cf
```

Inspect telemetry maintenance before applying it:

```bash
pnpm configure:cf:telemetry-maintenance
pnpm configure:cf:telemetry-maintenance:apply
```

The dry run lists R2 lifecycle and Basin Catalog settings: OTLP and Gateway staging objects
expire after 7 days; snapshot expiration keeps at least a 15-day window for queue-replay
idempotency and retains the last 10 snapshots; compaction targets 64 MB files (allowed
64/128/256/512 MB). Applying requires `PROVON_BASIN_SQL_TOKEN` or `CLOUDFLARE_API_TOKEN`.

Build, check, and publish fixed artifacts:

```bash
pnpm release:build
pnpm release:check
pnpm release:publish
```

Publishing uploads fixed artifacts only — it does not create resources or initialize D1. Apply
the current baseline explicitly before the first release:

```bash
pnpm release:db-init --remote
```

The project keeps only the current initialization baseline; development refactors do not
preserve old schema compatibility or migrate historical data. See
`scripts/release/README.md` for the release reference.

## 7. Verify public endpoints

```bash
curl --fail --silent https://api.provon.example/healthz
curl --fail --silent https://otel.provon.example/healthz
```

Request-facing workers return JSON health; pipeline, diagnostics, and maintenance return plain
`healthz: ok`; the warehouse responds on `/health`.

<Steps>
  <Step title="Sign in">
    Open the Workbench and sign in.
  </Step>
  <Step title="Create a key">
    Create a project API key through the API.
  </Step>
  <Step title="Send OTLP">
    POST traces to the OTLP origin and wait for queryability through the API.
  </Step>
  <Step title="Guard decision">
    Send a Guard request and confirm the decision.
  </Step>
  <Step title="Scheduled work">
    Confirm retention and maintenance cron logs.
  </Step>
</Steps>

> [!NOTE]
> A `2xx` OTLP response means accepted and queued. It does not prove the pipeline, warehouse
> Container, Basin Catalog, or Basin SQL read path completed.

## Local Cloudflare development

Copy `.dev.vars.example` to `.dev.vars` (`PROVON_AUTH_SECRET`, plus
`PROVON_BASIN_SQL_TOKEN` when querying real telemetry), then:

```bash
pnpm dev:cf          # API primary process plus OTLP/Gateway/MCP/pipeline/diagnostics/maintenance
pnpm dev:pages       # Workbench separately
```

Use `pnpm dev:worker:<name>` for one worker. Local emulation does not replace a staging
environment exercising real Queues, Basin SQL/Catalog, Containers, and Service Bindings.

## Current constraints

- Telemetry reads require the Cloudflare Basin SQL backend.
- The default read model uses trace summaries and requires the summary queue on writer deploys.
- The warehouse Container and its Service Binding are required for Iceberg mutations.
- Cloudflare cost, limits, regions, and recovery guarantees remain account-level responsibilities.
