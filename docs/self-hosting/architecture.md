---
description: How Provon's Workbench, API, ingest, background jobs, and storage map onto the Node process and Cloudflare Workers, including data flows, boundaries, and failure modes.
updated: 2026-12-19
---

# Self-hosting architecture

Provon keeps the same product responsibilities in both runtimes; only the process-to-platform
mapping differs. Understand which component owns data, traffic, and failure before choosing
stores and reverse-proxy rules.

## The four planes

```mermaid
flowchart LR
  Callers["Users · agents · exporters"] --> Fronts["Workbench · API · OTLP ingest"]
  Fronts --> Stores["Metadata · usage facts · telemetry · blobs"]
  Fronts --> Jobs["Queues and background execution"]
  Jobs --> Stores
  Jobs --> Out["Model providers · IdPs · connectors"]
```

| Plane            | Owns                                                                     | Node location                                      | Cloudflare location                                             |
| ---------------- | ------------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------- |
| Workbench        | Configuration, trace investigation, Findings, operations                 | Built Workbench served by the Node process         | Pages project (`provon-demo-app` in templates)                  |
| Control API      | Identity, orgs, projects, keys, provider settings, Rules, connectors     | Same Node process                                  | API Worker (`provon-demo-api`)                                  |
| Model and ingest | Routing, policy, guardrails, provider calls; OTLP acceptance and staging | Same Node process                                  | Gateway, OTLP, and MCP Workers                                  |
| Background       | Decoding, summaries, diagnostics, retention, work-item sync              | In-process loops and SQLite queues                 | Pipeline, diagnostics, maintenance Workers on Queues and cron   |
| Storage          | Metadata, usage facts, telemetry, blobs, queue/runtime state             | libSQL/SQLite files, DuckDB file, filesystem blobs | D1, metering D1, R2, KV, Basin Catalog, Queues, Durable Objects |

Planes are ownership boundaries, not mandatory processes. Node co-locates them in one process;
Cloudflare maps them to separate deployments and managed services.

## Node composition

```mermaid
flowchart TB
  Proxy["Reverse proxy or load balancer"] --> Server["node-server process (Hono)"]
  Server --> WB["Built SvelteKit Workbench"]
  Server --> API["Control API + OTLP + Guard"]
  Server --> Loops["Background loops"]
  API --> Meta["meta.db · libSQL"]
  API --> Meter["metering.db · libSQL"]
  API --> Jobs["jobs.db · libSQL queues"]
  API --> GW["gateway.db · libSQL state"]
  API --> Tel["telemetry.duckdb"]
  API --> Blob["blobs/ directory"]
  Loops --> Jobs
  Loops --> Tel
```

The Node entrypoint (`services/node-server`) composes the HTTP app, applies metadata and
usage-fact migrations **before listening**, serves the built Workbench, and starts local loops.
Default adapters are single-instance: four separate libSQL/SQLite files (metadata, metering,
jobs, Gateway state), one DuckDB telemetry file, and blobs/runtime state under the data dir.

> [!WARNING]
> Remote metadata alone does not scale Node horizontally: each process still runs independent
> local queues and schedulers. Use Cloudflare for shared queues and independently scaled storage.

## Cloudflare composition

```mermaid
flowchart TB
  Browser["Browser"] --> Pages["Pages Workbench"]
  Clients["API clients · OTel exporters"] --> APIW["API Worker"]
  Clients --> OTLPW["OTLP Worker"]
  APIW --> Stores["D1 · metering D1 · R2 · KV"]
  OTLPW --> Stores
  OTLPW --> Q1["Ingest / summary queues"]
  APIW --> Q2["Gateway / MCP service bindings"]
  Q1 --> Pipe["Pipeline Worker"]
  Q1 --> Diag["Diagnostics Worker"]
  Cron["Cron trigger"] --> Maint["Maintenance Worker"]
  Pipe --> WH["Warehouse Worker + Container"]
  Diag --> WH
  Maint --> WH
  WH --> Basin["Basin Catalog / Iceberg"]
```

| Deployment                   | Role                                                                           | Key backing resources                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Pages Workbench              | SvelteKit UI; calls the API origin                                             | Static Pages output and a thin session gate                                                                |
| API Worker                   | Sessions, control API, telemetry reads                                         | Meta D1, metering D1, blob R2, rate-limit bindings; Gateway/MCP/warehouse service bindings; coordinator DO |
| Gateway Worker               | Model traffic, routing, policy, guardrails, usage state                        | Meta D1, cache KV, blob R2, gateway-telemetry queue, two Durable Objects                                   |
| MCP Worker                   | Streamable-HTTP MCP ingress and hosted tool state                              | Meta D1, runtime-state DO; Gateway and warehouse service bindings                                          |
| OTLP Worker                  | Auth, validation, staging, queueing                                            | Meta D1, blob R2, ingest and summary producers                                                             |
| Pipeline Worker              | Consumers for ingest, gateway-telemetry, summaries                             | Meta + metering D1, blob R2, queues and DLQs, coordinator DO, warehouse binding                            |
| Diagnostics Worker           | Queued diagnosis execution and coordinator state                               | Meta + metering D1, blob R2, diagnostics queue, coordinator DO, Gateway binding                            |
| Maintenance Worker           | Cron housekeeping: retention, metadata maintenance, webhook and work-item sync | Meta + metering D1, blob R2, two cron triggers                                                             |
| Warehouse Worker + Container | Deterministic shard writes, Iceberg append and retention                       | Catalog coordinates, bounded Container pool, executor DO                                                   |

Workbench availability never sits on the model invocation path. Accepted OTLP payloads queue
before projection completes: a successful ingest response is **acceptance, not visibility**.
Internal Worker-to-Worker traffic uses Service Bindings, never public routes.

## Request and data flows

### Model invocation

```mermaid
flowchart LR
  Review["Guard review or diagnostic run"] --> Policy["Load routing and guardrail policy"]
  Policy --> Decrypt["Decrypt provider credential"]
  Decrypt --> Provider["Model provider (external)"]
  Provider --> Response["Provider-compatible response"]
  Response --> Evidence["Queue trace evidence"]
```

The call starts inside Provon from a Guard API evaluation, a hook decision, or a diagnostic run;
provider credentials stay server-side. Prompts and responses leave the deployment when the
selected provider is external — hosting privately does not make an external model private.

### OTLP ingest

```mermaid
flowchart LR
  Exporter["OTel exporter"] --> Validate["Auth, size, signal checks"]
  Validate --> Stage["Stage accepted payload in R2/blobs"]
  Stage --> Queue["Queue ingest job"]
  Queue --> Decode["Decode and normalize"]
  Decode --> Write["Write spans/logs/metrics"]
  Write --> Summarize["Summaries and diagnostic Rules"]
```

Acceptance and visibility are asynchronous. A `2xx` proves the payload was accepted and queued;
trace visibility is a separate verification gate.

### Control and connector flow

Browser sessions call the Control API. Provider credentials, connector secrets, and OAuth tokens
are encrypted with key material derived from `PROVON_AUTH_SECRET` before storage. Connector
actions and OAuth handshakes make outbound requests to the configured external systems.

## Storage boundaries

| Data class       | Contents                                                                        | Node                               | Cloudflare                               |
| ---------------- | ------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------- |
| Metadata         | Users, projects, keys, Rules, Findings, settings, encrypted secrets             | libSQL/SQLite file                 | Meta D1                                  |
| Usage aggregates | `usage_fact_daily` / `usage_fact_period` accumulators and `usage_fact_receipts` | Separate libSQL file               | Separate metering D1                     |
| Raw usage facts  | Per-record `usage_facts` (the five meters), rebuild source of truth             | DuckDB file                        | Warehouse Container / Basin Iceberg      |
| Telemetry        | Spans, logs, metrics, summaries, diagnostic evidence                            | DuckDB file                        | Basin Catalog / Iceberg; Basin SQL reads |
| Blobs            | OTLP staging, attachments, staged Gateway payloads                              | Local filesystem directory         | Blob R2 bucket                           |
| Runtime state    | Queued jobs, summary work, Gateway usage/target state, leases                   | Persistent files and SQLite queues | Queues, KV, Durable Objects              |

Writes land aggregates first and raw rows second; both are idempotent, so at-least-once retries
converge without double counting. Aggregates are retained permanently and are a **rebuildable
projection** of raw facts — no scheduled reconciliation, only on-demand rebuild; delivered
receipts prune after the replay window.

> [!IMPORTANT]
> Back up metadata, usage aggregates, and telemetry as one coordinated recovery set: metadata
> holds the tenant model and encrypted credentials, usage records what was called, telemetry
> holds the referenced evidence.

## Network boundary

Required inbound paths depend on enabled features:

| Caller        | Endpoint                                                             |
| ------------- | -------------------------------------------------------------------- |
| Browser       | Workbench and authentication callbacks (`/auth/*`)                   |
| OTel exporter | `/v1/traces`, `/v1/logs`, `/v1/metrics`                              |
| API client    | `/v1/*` routes allowed by its project key, including Guard decisions |

On Node these share one public origin behind a reverse proxy. On Cloudflare they split across
Pages, API, and OTLP origins; pipeline, diagnostics, maintenance, and warehouse are reached only
through Service Bindings, queues, or triggers.

Outbound may include model providers, identity providers, Connector OAuth/APIs, package
registries, and Cloudflare APIs during build or deploy. Document every egress dependency: a
private network is not automatically air-gapped.

## Failure boundaries

| Failure                      | Expected effect                                            |
| ---------------------------- | ---------------------------------------------------------- |
| Workbench unavailable        | API and OTLP continue if their processes are healthy       |
| Model provider unavailable   | Model call fails or follows retry/fallback policy          |
| Telemetry writer delayed     | Accepted evidence stays queued; visibility lags            |
| Metadata unavailable         | Sign-in, project lookup, policy, and most control ops fail |
| Background execution stopped | Projection, summaries, diagnostics, retention, sync lag    |
| Blob storage unavailable     | New staging ingest and attachment operations fail          |

`/healthz` reports runtime liveness and version, not dependency or end-to-end evidence checks;
the Warehouse Worker exposes `/health` instead. Design alerts around these boundaries — verify
the full path with synthetic checks in [Operations](./operations.md).
