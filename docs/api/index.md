---
description: Map of the Provon API — guard decisions, OTLP telemetry ingest, trace/observation reads, Guides, Memories, Workspace and Rules routes, capabilities, and conventions.
updated: 2026-12-31
---

# API Reference

Provon exposes three route families: **synchronous guard decisions**, **OTLP telemetry ingest**, and
**control/read APIs**. Configuration that applies to every project — Rules, Memories, Models, API
keys, and connected agents — is organization-owned (`/v1/organizations/:organizationId/...`);
project data (traces, tasks, source folders, connectors) stays project-scoped
(`/v1/projects/:projectId/...`). Task runners register and claim at `/v1/runners...`,
with the organization resolved from the API key, and report run lifecycle under
`/v1/projects/:projectId/runners/:runnerId/runs...`. Start here to pick the
route group, credential capability, and domain reference. For guard decisions use the official SDKs:
[TypeScript](../connect/typescript-sdk.md), [Python](../connect/python-sdk.md), and
[Go](../connect/go-sdk.md). The [Guardrail Evaluation API](./guardrail-evaluation.md) page
documents the internal wire contract those SDKs and hooks share, not a separate integration path.
Model/provider configuration lives in Workbench **Organization Settings → Models** and the
[Workspace API](./workspace.md).

```mermaid
flowchart LR
  C["Agent / exporter / app"] -->|"decide before action"| G["POST /v1/guard"]
  C -->|"observe after action"| O["OTLP /v1/traces · logs · metrics"]
  C -->|"read and manage"| R["/v1/projects/:id/* · /v1/organizations/:id/*"]
  G --> P["Project (when targeted)"]
  O --> P
  R --> P
  R --> ORG["Organization: Rules · Models · API keys · Memories"]
  P --> D["Traces · Tasks · Dashboards"]
```

## Choose an API

| Need                                                              | Reference                                                               | Auth capability                |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------ |
| Synchronous allow/deny/ask for a pending tool call                | [SDKs](../connect/sdks.md) · [wire contract](./guardrail-evaluation.md) | `guard:invoke`                 |
| Export traces, logs, metrics via OTLP/HTTP                        | [OTLP/HTTP](./otlp.md)                                                  | `telemetry:ingest`             |
| Search traces and inspect spans                                   | [Traces](./traces.md)                                                   | `telemetry:read`               |
| Query normalized logs and metrics                                 | [Telemetry](./telemetry.md)                                             | `telemetry:read`               |
| Build/query dashboards                                            | [Dashboards](./dashboards.md)                                           | `workspace:read`               |
| Look up normalized evidence fields                                | [Attribute reference](./tracing-attributes.md)                          | —                              |
| Read the agent-facing guides context                              | [Guides](./guides.md)                                                   | `guides:read`                  |
| Read/revise organization memories                                 | [Memory](./memories.md)                                                 | `memory:read` / `memory:write` |
| Orgs, projects, keys, model settings, unified Rules, task runners | [Workspace](./workspace.md)                                             | see page                       |
| Resolve/override model token prices                               | [Model Pricing](./model-pricing.md)                                     | `model-pricing:read/write`     |
| Run model-comparison Playgrounds                                  | [Playground](./playground.md)                                           | `models:manage`                |
| Service health                                                    | [`GET /healthz`](#health-check)                                         | none                           |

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

API keys authenticate machine traffic:

```http
Authorization: Bearer <PROVON_API_KEY>
```

An **organization API key** reaches every project in its organization and requires an explicit
project target on project-attributed machine routes — the `/v1/projects/:projectId/...` path or
the `x-provon-project-id` header on collection routes (`/v1/traces`, `/v1/memories`,
`/v1/model-prices`, …). It can call `POST /v1/guard` or `/v1/gateway/...` without a project; those
requests use organization rules only and skip project trace attribution and model review. A
**project-scoped API key** is restricted to its one project, which is derived from the key. Signed-in
Workbench sessions call organization routes under organization permissions and project-qualified
routes under project permissions; prefer keys for service clients. See
[Authentication](./authentication.md) for key lifecycle, sessions, and self-hosted secrets.

## Capabilities

The complete key capability vocabulary (single source of truth in `@provon/auth`):

| Capability            | Used for                                                               | Default key |
| --------------------- | ---------------------------------------------------------------------- | ----------- |
| `telemetry:ingest`    | OTLP trace/log/metric writes                                           | Yes         |
| `telemetry:read`      | Trace, log, metric, conversation, and observed-user reads              | Yes         |
| `guard:invoke`        | Synchronous guard decisions and guardrail profile/dry-run reads        | Yes         |
| `rules:read`          | Read the unified Rules document (enforce, guide, learn)                | Yes         |
| `memory:read`         | Memory list, context, and record reads                                 | Yes         |
| `gateway:invoke`      | LLM Gateway proxy and real-time model invocations                      | Yes         |
| `model-pricing:read`  | Resolved model prices and match checks                                 | Yes         |
| `guides:read`         | Read the agent-facing guides context                                   | Yes         |
| `workspace:read`      | Organization/project discovery and model-settings reads                | Yes         |
| `rules:write`         | Create, update, delete, reset, and configure Rules                     | No          |
| `memory:write`        | Add, revise, and delete memories                                       | Yes         |
| `gateway:manage`      | Provider key and model-binding writes (Organization Settings → Models) | No          |
| `model-pricing:write` | Organization model price overrides                                     | No          |
| `workspace:write`     | Supported project configuration writes                                 | No          |
| `models:manage`       | Playground canvas, Agent column, and Execution writes                  | No          |
| `tasks:read`          | Task list and thread reads                                             | No          |
| `tasks:write`         | Create and respond to tasks                                            | No          |
| `tasks:run`           | Task runner registration, claim, and run lifecycle                     | No          |
| `mcp:invoke`          | MCP proxy tool invocation                                              | No          |
| `mcp:manage`          | MCP server/tool catalog and policy management                          | No          |

Keys created without an explicit `capabilities` list receive the ten default capabilities marked
**Yes** (including `memory:write` for adding and curating memories). Grant only what the workload needs;
the other mutation capabilities must be requested explicitly.

## Public and project-qualified paths

```text
Project-scoped key:   GET /v1/traces                       # project derived from the key
Organization key:     GET /v1/traces + x-provon-project-id  # explicit project target
Workbench:            GET /v1/projects/:projectId/traces
Organization config:  GET /v1/organizations/:organizationId/rules
```

Public routes accept API keys; an organization key supplies the project target through
`x-provon-project-id` on collection routes or the `/v1/projects/:projectId/...` path. The
project-qualified form verifies that the credential or session can access the requested project
and resolves the owning organization for organization-owned configuration. Not every mounted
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
bodies receive `413 PAYLOAD_TOO_LARGE`.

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
