---
description: How Provon authenticates API clients and Workbench sessions — project API keys, the full capability vocabulary and defaults, key rotation, and self-hosted auth secrets.
updated: 2026-12-19
---

# Authentication

Provon has two authentication paths. Machine workloads use a **project API key**; humans use a
**signed-in Workbench session**. Provider credentials, connector tokens, and upstream model keys are
not Provon credentials — keep them in provider/connector configuration and never send them as API or
OTLP credentials.

| Path            | Used by                                               | Credential                               | Scope                                        |
| --------------- | ----------------------------------------------------- | ---------------------------------------- | -------------------------------------------- |
| Project API key | Agents, exporters, CLIs, automation, server workloads | `Authorization: Bearer <PROVON_API_KEY>` | Exactly one project; capability list         |
| Browser session | Signed-in Workbench users                             | AuthJS session cookie                    | Project-qualified routes per role permission |

```mermaid
flowchart TD
  R["Request"] --> A{"Credential?"}
  A -->|"Bearer sk_provon_..."| K["Project API key"]
  A -->|"Session cookie"| S["Workbench session"]
  K --> C{"Has capability?"}
  S --> P{"Has project permission?"}
  C -->|"yes"| OK["Route handler"]
  C -->|"no"| F403["403 FORBIDDEN"]
  P -->|"yes"| OK
  P -->|"no"| F403
  A -->|"none / invalid"| U401["401 UNAUTHORIZED"]
```

## Project API keys

Use keys for OTLP ingest, trace/log/metric/conversation reads, guard decisions, memory access,
diagnostics, model settings discovery, and CLI commands such as `provon traces`. Every key carries an
explicit capability set; grant only what the workload needs.

| Capability            | Default | Typical use                                                       |
| --------------------- | ------- | ----------------------------------------------------------------- |
| `telemetry:ingest`    | Yes     | OTLP exporters and agent-hook uploads                             |
| `telemetry:read`      | Yes     | Trace, log, metric, conversation, and observed-user queries       |
| `guard:invoke`        | Yes     | Synchronous guard decisions; guardrail profile/dry-run reads      |
| `rules:read`          | Yes     | Read the unified Rules document (guardrails + diagnosis + memory) |
| `memory:read`         | Yes     | Memory list, bounded context, and record reads                    |
| `gateway:invoke`      | Yes     | LLM Gateway proxy and real-time model invocations                 |
| `model-pricing:read`  | Yes     | Resolved model prices and match checks                            |
| `diagnostics:read`    | Yes     | Finding, diagnostic Rule, and settings inspection                 |
| `workspace:read`      | Yes     | Organization/project discovery and model-settings reads           |
| `rules:write`         | No      | Create, update, reset, or configure Rules                         |
| `memory:write`        | Yes     | Upsert (`/sync`), revise, and delete memories                     |
| `gateway:manage`      | No      | Provider key and model mapping writes (Settings → Models)         |
| `model-pricing:write` | No      | Project price overrides                                           |
| `diagnostics:write`   | No      | Runs, backfills, review updates, repair handoff                   |
| `workspace:write`     | No      | Supported project configuration writes                            |
| `models:manage`       | No      | Playground canvas, Agent column, and Execution writes             |
| `mcp:invoke`          | No      | MCP proxy tool invocation                                         |
| `mcp:manage`          | No      | MCP server/tool catalog and access-policy management              |

When a key is created without `capabilities`, the deployer grants exactly the ten default
capabilities: `telemetry:ingest`, `telemetry:read`, `diagnostics:read`, `rules:read`,
`memory:read`, `memory:write`, `gateway:invoke`, `guard:invoke`, `model-pricing:read`, and
`workspace:read`. `memory:write` is included so the file-first `MEMORY.md` sync can upsert entries
with the default project key; create an explicit read-only key set to remove it. Every other
capability — including `rules:write` and `diagnostics:write` — must be requested explicitly. An
unknown capability string is rejected at key creation.

> [!WARNING]
> Never expose project API keys in browser code, trace attributes, connector configuration fields,
> or GitHub Issue bodies. Keep keys in server-side secret storage.

### Create and rotate keys

1. **Create** — in Workbench **API keys**, create a key with the minimum capabilities and copy the
   secret immediately; only a masked prefix is stored.
2. **Separate workloads** — one ingest key per exporter/environment, one guard key per boundary, one
   read key for CI, and a narrow write key for automation.
3. **Rotate** — create the replacement with the same capabilities, deploy it, verify a real request,
   then revoke the old key. Revocation is immediate for new requests.

Key management routes (`GET/POST/PATCH/DELETE /v1/projects/:projectId/api-keys`) are session-only:
a project key cannot manage itself. See [Workspace API](./workspace.md#project-api-keys).

### Public vs project-qualified paths

```text
Project key:   GET /v1/traces            GET /v1/model-prices
Session:       GET /v1/projects/:projectId/traces
```

The key selects the project on public paths. Prefer public paths where the domain provides them;
project-qualified paths additionally check the requested `:projectId`. The key-derived
`POST /v1/guard` rejects session callers — sessions use `POST /v1/projects/:projectId/guard`.

## Browser sessions

Workbench sign-in uses AuthJS-backed session cookies for human UI access and project-qualified
application routes. Sessions are **not** OTLP credentials and must not be used by exporters or agent
workloads. Route authorization uses membership roles (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) and the
permissions in [Workspace](./workspace.md#authorization-matrix).

## Errors

| Status | Code           | Meaning                                                                                          |
| ------ | -------------- | ------------------------------------------------------------------------------------------------ |
| `401`  | `UNAUTHORIZED` | Missing/invalid key, or a session-only route called with a bearer key                            |
| `403`  | `FORBIDDEN`    | Key valid but missing the required capability, e.g. `API key missing capability: telemetry:read` |
| `403`  | `FORBIDDEN`    | Session lacks the required project permission                                                    |

The error body uses the common envelope `{ "error": { "code", "message", "details" } }`. Use the HTTP
status as the primary retry/control signal.

## Self-hosted secrets and origins

Set a stable `PROVON_AUTH_SECRET` (32+ random bytes) in production. It signs sessions and seals
stored OAuth/connector credentials; every runtime sharing the metadata store must use the same value
or sessions and sealed credentials become unreadable. The Node runtime reads only
`PROVON_AUTH_SECRET` — unset outside development fails configuration; in development it persists a
generated secret at `<runtimeDataDir>/secrets/runtime-auth-secret`.

| Variable                    | Purpose                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------- |
| `PROVON_AUTH_SECRET`        | Session signing and stored-secret encryption; stable and identical across runtimes                |
| `PROVON_AUTH_ORIGIN`        | Exact API/auth callback origin(s); comma-separated, falls back to `AUTH_URL`                      |
| `PROVON_WORKBENCH_ORIGINS`  | Exact browser origins allowed for the Workbench                                                   |
| `PROVON_AUTH_COOKIE_DOMAIN` | Shared parent domain for split subdomains; a leading dot is added when absent                     |
| `PROVON_AUTH_TRUST_HOST`    | Set `true` only behind a trusted ingress that overwrites forwarded headers (or `AUTH_TRUST_HOST`) |

## Identity providers

Self-hosted deployments configure AuthJS providers through environment variables: GitHub, Google,
and Apple OAuth, plus generic OIDC via `AUTH_OIDC_*`. See
[Self-hosting configuration](../self-hosting/configuration.md#sign-in-providers) for the exact
variables and callback URLs.

## Related

- [API overview](./index.md) · [Guardrail Evaluation](./guardrail-evaluation.md) ·
  [OTLP ingest](./otlp.md) · [Workspace API](./workspace.md)
- [Memory API](./memories.md)
