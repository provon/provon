---
description: Map of the Provon API — guard decisions, OTLP telemetry ingest, trace/observation reads, Findings, Memories, Workspace and Rules routes, capabilities, and conventions.
updated: 2026-12-19
---

# API Reference

Provon exposes three route families: **synchronous guard decisions**, **OTLP telemetry ingest**, and
**project-scoped control/read APIs**. Start here to pick the route group, credential capability, and
domain reference. For the integration-oriented guard walkthrough see the
[Guard API guide](../connect/guard-api.md); typed clients are documented for
[TypeScript](../connect/typescript-sdk.md), [Python](../connect/python-sdk.md), and
[Go](../connect/go-sdk.md). Model/provider configuration lives in Workbench **Settings → Models** and
the [Workspace API](./workspace.md).

```mermaid
flowchart LR
  C["Agent / exporter / app"] -->|"decide before action"| G["POST /v1/guard"]
  C -->|"observe after action"| O["OTLP /v1/traces · logs · metrics"]
  C -->|"read and manage"| R["/v1/projects/:id/*"]
  G --> P["Project"]
  O --> P
  R --> P
  P --> D["Rules · Findings · Memories · Dashboards"]
```

## Choose an API

| Need                                                | Reference                                                                                  | Auth capability                          |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Synchronous allow/deny/ask for a pending tool call  | [Guardrail Evaluation](./guardrail-evaluation.md) · [Guard guide](../connect/guard-api.md) | `guard:invoke`                           |
| Export traces, logs, metrics via OTLP/HTTP          | [OTLP/HTTP](./otlp.md)                                                                     | `telemetry:ingest`                       |
| Search traces and inspect spans                     | [Traces](./traces.md)                                                                      | `telemetry:read`                         |
| Query normalized logs and metrics                   | [Telemetry](./telemetry.md)                                                                | `telemetry:read`                         |
| Build/query dashboards                              | [Dashboards](./dashboards.md)                                                              | `workspace:read`                         |
| Look up normalized evidence fields                  | [Attribute reference](./tracing-attributes.md)                                             | —                                        |
| Review Findings or schedule diagnostic Runs         | [Findings](./findings.md)                                                                  | `diagnostics:read` / `diagnostics:write` |
| Read/revise project memories                        | [Memory](./memories.md)                                                                    | `memory:read` / `memory:write`           |
| Orgs, projects, keys, model settings, unified Rules | [Workspace](./workspace.md)                                                                | see page                                 |
| Resolve/override model token prices                 | [Model Pricing](./model-pricing.md)                                                        | `model-pricing:read/write`               |
| Run model-comparison Playgrounds                    | [Playground](./playground.md)                                                              | `models:manage`                          |
| Service health                                      | [`GET /healthz`](#health-check)                                                            | none                                     |

## Base URLs

| Route group        | Managed origin                         | Local Node origin          |
| ------------------ | -------------------------------------- | -------------------------- |
| Guard decisions    | `https://api.provon.dev`               | `http://127.0.0.1:3000`    |
| Control / read API | `https://<your-provon-api-origin>/v1`  | `http://127.0.0.1:3000/v1` |
| OTLP ingest        | `https://<your-provon-otel-origin>/v1` | `http://127.0.0.1:3000/v1` |

Set the API and OTLP origins independently; do not derive the OTLP origin by rewriting the API
host — split/self-hosted deployments may serve them on different services. On managed deployments the
per-service origins are listed in the Workbench **Connect** step; on a single-origin self-hosted
deployment use the path forms above. The Workbench UI origin is separate again.

## Authentication

Project API keys authenticate machine traffic:

```http
Authorization: Bearer <PROVON_API_KEY>
```

Each key belongs to exactly one project. Public `/v1/*` routes infer org and project from the key
and never accept a caller-selected project id. Signed-in Workbench sessions call
`/v1/projects/:projectId/*` routes under project permissions; prefer keys for service clients. See
[Authentication](./authentication.md) for key lifecycle, sessions, and self-hosted secrets.

## Capabilities

The complete key capability vocabulary (single source of truth in `@provon/auth`):

| Capability            | Used for                                                        | Default key |
| --------------------- | --------------------------------------------------------------- | ----------- |
| `telemetry:ingest`    | OTLP trace/log/metric writes                                    | Yes         |
| `telemetry:read`      | Trace, log, metric, conversation, and observed-user reads       | Yes         |
| `guard:invoke`        | Synchronous guard decisions and guardrail profile/dry-run reads | Yes         |
| `rules:read`          | Read the unified Rules document (guardrails, diagnosis, memory) | Yes         |
| `memory:read`         | Memory list, context, and record reads                          | Yes         |
| `gateway:invoke`      | LLM Gateway proxy and real-time model invocations               | Yes         |
| `model-pricing:read`  | Resolved model prices and match checks                          | Yes         |
| `diagnostics:read`    | Finding, diagnostic Rule, and settings reads                    | Yes         |
| `workspace:read`      | Organization/project discovery and model-settings reads         | Yes         |
| `rules:write`         | Configure, reset, and revise Rules                              | No          |
| `memory:write`        | Upsert (`/sync`), revise, and delete memories                   | Yes         |
| `gateway:manage`      | Provider key and model-binding writes (Settings → Models)       | No          |
| `model-pricing:write` | Project model price overrides                                   | No          |
| `diagnostics:write`   | Runs, backfills, Finding review, repair handoff                 | No          |
| `workspace:write`     | Supported project configuration writes                          | No          |
| `models:manage`       | Playground canvas, Agent column, and Execution writes           | No          |
| `mcp:invoke`          | MCP proxy tool invocation                                       | No          |
| `mcp:manage`          | MCP server/tool catalog and policy management                   | No          |

Keys created without an explicit `capabilities` list receive the ten default capabilities marked
**Yes** (including `memory:write` for the MEMORY.md sync). Grant only what the workload needs;
the other mutation capabilities must be requested explicitly.

## Public and project-qualified paths

```text
Project key:   GET /v1/traces                 # scope derived from the key
Workbench:     GET /v1/projects/:projectId/traces
```

The public form requires a project API key and derives scope from it. The project-qualified form also
verifies that the credential or session can access the requested project. Not every mounted
Workbench route is a public integration contract: account setup, organization membership, and
connector OAuth callbacks are documented in user guides and [Workspace](./workspace.md).

## Request and response conventions

| Convention     | Rule                                                                                               |
| -------------- | -------------------------------------------------------------------------------------------------- |
| Content type   | JSON requests send `Content-Type: application/json`                                                |
| Timestamps     | Unix milliseconds unless a page states otherwise                                                   |
| Pagination     | List APIs return `pagination.nextCursor`; pass cursors through unchanged                           |
| Unknown fields | Not an extension mechanism; strict endpoints reject removed/unknown selectors                      |
| OTLP writes    | `200` means asynchronous acceptance, not query visibility                                          |
| Retries        | Domain-specific; see each endpoint page                                                            |
| Body limit     | Every `POST`/`PUT`/`PATCH`/`DELETE` under `/v1/` is capped at **1 MiB** by the platform middleware |

Body-limit exceptions: `/v1/guard` (both guard routes) uses **512 KiB**, and the OTLP signal routes
`/v1/traces`, `/v1/logs`, `/v1/metrics` set their own decoded limit (10 MiB default). Oversized
bodies receive `413 PAYLOAD_TOO_LARGE` (the guard route itself may return
`413 GUARD_PAYLOAD_TOO_LARGE`).

Common error envelope:

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "API key missing capability: telemetry:read",
    "details": {}
  }
}
```

Some domain endpoints predate the common envelope and return a shorter `{ "error": "...", "message": "..." }`
body. Use the HTTP status as the primary control signal and the domain page for its exact shape.

## First read request

```bash
export PROVON_API_URL="https://<your-provon-api-origin>/v1"
export PROVON_API_KEY="..."

curl "$PROVON_API_URL/traces?limit=10" \
  -H "Authorization: Bearer $PROVON_API_KEY"
```

`401` means the credential is missing or invalid; `403` means the key is valid but lacks the
required capability.

## Health check

All deployments expose `GET /healthz` (no authentication):

```json
{
  "status": "ok",
  "version": "...",
  "deploymentTarget": "...",
  "accessContext": "..."
}
```

## Next

<CardGrid columns="3">
  <Card title="Quickstart" icon="rocket" href="../get-started/quickstart.md" desc="A working guard loop in about 10 minutes."/>
  <Card title="Authentication" icon="key" href="./authentication.md" desc="Keys, capabilities, sessions, and self-hosted secrets."/>
  <Card title="Workspace API" icon="server" href="./workspace.md" desc="Organizations, projects, keys, settings, and Rules."/>
</CardGrid>
