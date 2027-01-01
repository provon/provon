---
description: How Provon authenticates API clients and Workbench sessions — organization and project-scoped API keys, the full capability vocabulary and defaults, key rotation, and self-hosted auth secrets.
updated: 2026-12-31
---

# Authentication

Provon has two authentication paths. Machine workloads use an **API key** — either an
**organization API key** (reaches every project in the organization) or a **project-scoped API
key** (restricted to one project); humans use a **signed-in Workbench session**. Provider
credentials, connector tokens, and upstream model keys are not Provon credentials — keep them in
provider/connector configuration and never send them as API or OTLP credentials.

| Path                   | Used by                                               | Credential                               | Scope                                                     |
| ---------------------- | ----------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------- |
| Organization API key   | Agents, exporters, CLIs, automation, server workloads | `Authorization: Bearer <PROVON_API_KEY>` | Every project in one organization; capability list        |
| Project-scoped API key | Workloads that should stay within one project         | `Authorization: Bearer <PROVON_API_KEY>` | Exactly one project; capability list                      |
| Browser session        | Signed-in Workbench users                             | AuthJS session cookie                    | Organization settings by org role; project routes by role |

```mermaid
flowchart TD
  R["Request"] --> A{"Credential?"}
  A -->|"Bearer sk_provon_..."| K["Organization or project-scoped API key"]
  A -->|"Session cookie"| S["Workbench session"]
  K --> C{"Has capability?"}
  S --> P{"Has organization or project permission?"}
  C -->|"yes"| OK["Route handler"]
  C -->|"no"| F403["403 FORBIDDEN"]
  P -->|"yes"| OK
  P -->|"no"| F403
  A -->|"none / invalid"| U401["401 UNAUTHORIZED"]
```

## API keys

Use keys for OTLP ingest, trace/log/metric/conversation reads, guard decisions, memory access,
checks, model settings discovery, and CLI commands such as `provon traces`. Both key scopes share
one capability vocabulary; every key carries an explicit capability set — grant only what the
workload needs.

| Capability            | Default | Typical use                                                            |
| --------------------- | ------- | ---------------------------------------------------------------------- |
| `telemetry:ingest`    | Yes     | OTLP exporters and agent-hook uploads                                  |
| `telemetry:read`      | Yes     | Trace, log, metric, conversation, and observed-user queries            |
| `guard:invoke`        | Yes     | Synchronous guard decisions; guardrail profile/dry-run reads           |
| `rules:read`          | Yes     | Read the unified Rules document (enforce, guide, learn)                |
| `memory:read`         | Yes     | Memory list, bounded context, and record reads                         |
| `gateway:invoke`      | Yes     | LLM Gateway proxy and real-time model invocations                      |
| `model-pricing:read`  | Yes     | Resolved model prices and match checks                                 |
| `guides:read`         | Yes     | Read the agent-facing guides context                                   |
| `workspace:read`      | Yes     | Organization/project discovery and model-settings reads                |
| `rules:write`         | No      | Create, update, delete, reset, or configure Rules                      |
| `memory:write`        | Yes     | Add, revise, and delete memories                                       |
| `gateway:manage`      | No      | Provider key and model mapping writes (Organization Settings → Models) |
| `model-pricing:write` | No      | Organization model price overrides and custom prices                   |
| `workspace:write`     | No      | Supported organization/project configuration writes                    |
| `models:manage`       | No      | Playground canvas, Agent column, and Execution writes                  |
| `tasks:read`          | No      | Task list and thread reads                                             |
| `tasks:write`         | No      | Create and respond to tasks                                            |
| `tasks:run`           | No      | Task runner registration, claim, and run lifecycle                     |
| `mcp:invoke`          | No      | MCP proxy tool invocation                                              |
| `mcp:manage`          | No      | MCP server/tool catalog and access-policy management                   |

When a key is created without `capabilities`, the deployer grants exactly the ten default
capabilities: `telemetry:ingest`, `telemetry:read`, `guides:read`, `rules:read`,
`memory:read`, `memory:write`, `gateway:invoke`, `guard:invoke`, `model-pricing:read`, and
`workspace:read`. `memory:write` is included so the default key can add, edit and delete
memories; create an explicit read-only key set to remove it. Every other
capability — including `rules:write`, `tasks:read`, `tasks:write`, and `tasks:run` — must be
requested explicitly. An unknown capability string is rejected at key creation.

> [!WARNING]
> Never expose API keys in browser code, trace attributes, connector configuration fields,
> or GitHub Issue bodies. Keep keys in server-side secret storage.

### Key scope and project targeting

- **Organization API key** — acts on the whole organization. On **project-attributed machine
  routes** (`/v1/traces`, `/v1/logs`, `/v1/metrics`, `/v1/memories`, `/v1/model-prices`, and
  project-qualified paths) it must name a project target: either the `/v1/projects/:projectId/...`
  path or the `x-provon-project-id` header on a collection route. It can call `POST /v1/guard` or
  `/v1/gateway/...` without a project; those requests evaluate organization rules only and skip
  project trace attribution and model review. The key can reach every project in its
  organization — a deleted or foreign project id is rejected.
- **Project-scoped API key** — restricted to its one project. That project is derived from the
  key, so project-less public routes need no header, and a mismatched `:projectId` path returns
  `403`. It cannot register, heartbeat, or claim runs on the organization task runner routes.
- **Task runners** — one coding agent on one device in one organization. Registration, heartbeat,
  deregister, and claim use `/v1/runners...` and require an organization-scoped API key with
  `tasks:run`. The server resolves the organization from the key. Run
  lifecycle and source folders stay under `/v1/projects/:projectId/...`, and each claimed run
  carries its project id. See [Workspace API · Tasks and runners](./workspace.md#tasks-and-runners).

```text
Organization key:      POST /v1/guard + x-provon-project-id: <project>   or   POST /v1/projects/<project>/guard
                       POST /v1/guard (no project target: organization rules only)
Project-scoped key:    GET  /v1/traces                                   (project from the key)
Session:               GET  /v1/projects/:projectId/traces
```

### Create and rotate keys

1. **Create** — in Workbench **Organization Settings → API keys** (`/settings/organizations/:slug/api-keys`),
   create a key with the minimum capabilities, choose `scope` (`org` by default, or `project` with
   a `projectId`), and copy the secret immediately; only a masked prefix is stored. A browser-login
   `provon runner start` profile creates organization-scoped keys through
   `POST /v1/organizations/:organizationId/api-keys` for the runner (`tasks:run`) and task agent
   (`guard:invoke`, `telemetry:ingest`, `memory:read`, `guides:read`).
2. **Separate workloads** — one ingest key per exporter/environment, one guard key per boundary, one
   read key for CI, and a narrow write key for automation.
3. **Rotate** — create the replacement with the same capabilities, deploy it, verify a real request,
   then revoke the old key. Revocation is immediate for new requests.

Key management routes (`GET/POST/PATCH/DELETE /v1/organizations/:organizationId/api-keys` and their
usage-policy sub-routes) are session-only: an API key cannot manage itself. The project-qualified
routes (`/v1/projects/:projectId/api-keys...`) remain as a project-context entry point and operate
on the owning organization. See [Workspace API](./workspace.md#api-keys).

### Public vs project-qualified paths

Public key routes (`/v1/traces`, `/v1/memories`, `/v1/model-prices`, …) accept both key scopes: a
project-scoped key resolves its own project, while an organization key needs an explicit project
target (`x-provon-project-id` header on collection routes, `:projectId` path on project-qualified
routes). Project-qualified paths verify that the credential or session can access the requested
project. The key-derived `POST /v1/guard` route rejects session callers — sessions use
`POST /v1/projects/:projectId/guard`.

## Browser sessions

Workbench sign-in uses AuthJS-backed session cookies for human UI access, organization settings
routes (`/v1/organizations/:organizationId/...`), and project-qualified application routes. Sessions
are **not** OTLP credentials and must not be used by exporters or agent workloads. Route
authorization uses membership roles (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) and the permissions in
[Workspace](./workspace.md#authorization-matrix).

## Errors

| Status | Code           | Meaning                                                                                                                        |
| ------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `401`  | `UNAUTHORIZED` | Missing/invalid key, or a session-only route called with a bearer key                                                          |
| `403`  | `FORBIDDEN`    | Key valid but missing the required capability, e.g. `API key missing capability: telemetry:read`                               |
| `403`  | `FORBIDDEN`    | Organization key used without a project target on a project-attributed route, or a project-scoped key used for another project |
| `403`  | `FORBIDDEN`    | Session lacks the required organization or project permission                                                                  |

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
