# API Reference

Provon separates guard decisions, telemetry ingest, and project-scoped control/read APIs. Start
here to choose the correct route group, credential capability, and domain reference.

For the integration-oriented overview of the decision surfaces —
`POST /v1/eval` for tool-call decisions — see the
[Guard API guide](../connect/guard-api.md). Typed clients are
documented under the [TypeScript](../connect/typescript-sdk.md), [Python](../connect/python-sdk.md), and [Go](../connect/go-sdk.md) SDKs.
Model and provider configuration for model-backed checks is managed in Workbench
**Settings → Models**; the corresponding control routes are documented in the
[Workspace API](./workspace.md).

## Choose An API

### Guard decisions

<CardGrid columns="2">
  <Card title="Guardrail Evaluation API" icon="shield-check" href="./guardrail-evaluation.md">
    Synchronous allow/deny/ask decisions for a pending tool call; used by hooks and SDKs.
  </Card>
  <Card title="Guard API guide" icon="radar" href="../connect/guard-api.md">
    curl example, base URLs, fail modes, and client choice.
  </Card>
</CardGrid>

### Telemetry ingest

<CardGrid columns="2">
  <Card title="OTLP/HTTP API" icon="plug" href="./otlp.md">
    Export OpenTelemetry signals.
  </Card>
</CardGrid>

### Read and observe

<CardGrid columns="2">
  <Card title="Trace Read API" icon="route" href="./traces.md">
    Search traces or inspect complete spans.
  </Card>
  <Card title="Telemetry Read API" icon="database" href="./telemetry.md">
    Query normalized logs and metrics.
  </Card>
  <Card title="Dashboards API" icon="radar" href="./dashboards.md">
    Build and query project dashboards.
  </Card>
  <Card title="Attribute reference" icon="book-marked" href="./tracing-attributes.md">
    Look up normalized evidence fields.
  </Card>
</CardGrid>

### Diagnose and improve

<CardGrid columns="3">
  <Card title="Findings API" icon="stethoscope" href="./findings.md">
    Review Findings or schedule diagnostic Runs.
  </Card>
  <Card title="Model Pricing API" icon="wrench" href="./model-pricing.md">
    Resolve or override model token prices.
  </Card>
</CardGrid>

### Control and tools

<CardGrid columns="3">
  <Card title="Workspace API" icon="server" href="./workspace.md">
    Manage organizations, projects, and keys.
  </Card>
  <Card title="Playground API" icon="flask-conical" href="./playground.md">
    Run model comparison Playgrounds.
  </Card>
  <Card title="Health endpoint" icon="shield-check" href="#health-check">
    Check service health.
  </Card>
</CardGrid>

## Base URLs

| Route group          | Managed base URL                       | Local Node base URL        |
| -------------------- | -------------------------------------- | -------------------------- |
| Control and read API | `https://<your-provon-api-origin>/v1`  | `http://127.0.0.1:3000/v1` |
| OTLP ingest          | `https://<your-provon-otel-origin>/v1` | `http://127.0.0.1:3000/v1` |

Set each origin independently. Do not derive the OTLP origin by rewriting the API host;
self-hosted and split Cloudflare deployments can place them on different services.

The `api` and `otel` placeholders stand for the per-service origins of your own deployment — for
example `https://<your-provon-api-origin>/v1` for the control API and
`https://<your-provon-workbench-origin>` for the Workbench UI. On a managed deployment the
per-service origins are listed in the Workbench **Connect** step; on a single-origin self-hosted
deployment, use the path forms shown in the Local Node column.

## Authentication

Project API keys authenticate service clients:

```http
Authorization: Bearer <PROVON_API_KEY>
```

Each key belongs to exactly one project. Public `/v1/*` routes infer the organization and project
from the key; they do not accept a caller-selected project ID.

Signed-in Workbench sessions can call project-qualified application routes according to project
permissions. Public service clients should prefer project API keys.

See [Authentication](./authentication.md) for key capabilities, browser-session boundaries, and
self-hosted identity settings.

## Capabilities

Grant only the capabilities required by the client:

| Capability            | Used for                                                                              |
| --------------------- | ------------------------------------------------------------------------------------- |
| `telemetry:ingest`    | OTLP trace, log, and metric writes                                                    |
| `telemetry:read`      | Trace, log, metric, conversation, and observed-user reads                             |
| `rules:read`          | Read the unified Rules document (enforcement and diagnosis)                           |
| `rules:write`         | Configure, reset, and revise Rules                                                    |
| `evaluations:invoke`  | Unified eval stages, synchronous guard decisions, and guardrail profile/dry-run reads |
| `gateway:manage`      | Provider Key and model-binding writes (Workbench Settings → Models)                   |
| `model-pricing:read`  | Resolved model price reads and match checks                                           |
| `model-pricing:write` | Project model price overrides                                                         |
| `diagnostics:read`    | Finding and Rule reads                                                                |
| `diagnostics:write`   | Runs, backfills, Finding review, and repair handoff                                   |
| `workspace:read`      | Project discovery, model settings reads, and dashboard definitions                    |
| `workspace:write`     | Project-level configuration writes where supported                                    |
| `models:manage`       | Playground canvas, Agent column, and Execution writes                                 |

The default project key contains the common ingest and read capabilities (including
`rules:read`). Mutation capabilities such as `rules:write` and `diagnostics:write` must be granted
explicitly.

## Public And Workbench Routes

Several domains expose paired paths:

```text
Public service client:  GET /v1/traces
Signed-in Workbench:    GET /v1/projects/:projectId/traces
```

The public form requires a project API key and derives scope from it. The project-qualified form
also verifies that the credential or session can access the requested project.

Not every mounted Workbench route is a public integration contract. Account setup, organization
membership, and connector OAuth callbacks are documented in their user guides rather than as
service APIs.

The [Workspace API](./workspace.md) documents the project-qualified management routes that are
stable for both browser sessions and API-key callers where noted. The [Playground API](./playground.md)
documents the project-scoped comparison canvas routes.

## Request And Response Conventions

- JSON request bodies use `Content-Type: application/json`.
- Timestamps in control and read APIs are Unix milliseconds unless a page says otherwise.
- List APIs use `pagination.nextCursor`; pass cursors through unchanged.
- Unknown JSON fields should not be used as an extension mechanism.
- A successful OTLP response means asynchronous acceptance, not immediate query visibility.
- Mutation retry behavior is domain-specific.
- **Global request-body limit.** Every `POST`/`PUT`/`PATCH`/`DELETE` under `/v1/` is capped at 1 MiB
  by the platform-wide body middleware (no runtime override), except the OTLP ingest signals
  (`/v1/traces`, `/v1/logs`, `/v1/metrics`) which set their own limits. Larger bodies receive `413
PAYLOAD_TOO_LARGE`.

Authentication and common adapter errors use:

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "API key missing capability: telemetry:read",
    "details": {}
  }
}
```

Some domain endpoints predate the common error envelope and return a shorter
`{ "error": "...", "message": "..." }` body. Use the HTTP status as the primary control signal and
the domain page for its exact error shape.

## First Read Request

```bash
export PROVON_API_URL="https://<your-provon-api-origin>/v1"
export PROVON_API_KEY="..."

curl "$PROVON_API_URL/traces?limit=10" \
  -H "Authorization: Bearer $PROVON_API_KEY"
```

A `401` means the credential is missing or invalid. A `403` means the key is valid but lacks the
required capability.

## Health Check

All deployments expose a health endpoint:

```http
GET /healthz
```

Response:

```json
{
  "status": "ok",
  "version": "...",
  "deploymentTarget": "...",
  "accessContext": "..."
}
```
