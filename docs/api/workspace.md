---
description: Workspace API reference — organizations, projects, organization API keys and usage policies, organization Gateway/model settings, the unified Rules document (enforce, guide, learn), integrations, and setup routes.
updated: 2026-12-31
---

# Workspace API

The Workspace API manages organizations, projects, organization API keys, members, organization
Gateway/model settings, the unified Rules document, memories, task runners, and integrations.
Configuration that applies to every project — Rules, Memories, Models, API keys, and connected
agents — is **organization-owned** under `/v1/organizations/:organizationId/...`;
project-qualified routes (`/v1/projects/:projectId/...`) remain for project data (traces, tasks,
source folders, connectors) and as project-context entry points that resolve the owning
organization. There is no project inheritance layer. Base URL:
`https://<your-provon-api-origin>/v1` (local: `http://127.0.0.1:3000/v1`).

| Domain              | Routes                                          | Credential                                              |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------- |
| Organizations       | `/v1/organizations...`                          | Collection read: key; rest: session                     |
| Projects            | `/v1/projects...`                               | List/read: key or session; management: session          |
| API keys & policies | `/v1/organizations/:id/api-keys...`             | Session only                                            |
| Gateway settings    | `/v1/organizations/:id/gateway...`              | Session                                                 |
| Rules & guides      | `/v1/organizations/:id/rules...`, `/guides...`  | Session; project-qualified routes accept keys           |
| Memories            | `/v1/organizations/:id/memories...`             | Session; project/public routes accept keys              |
| Task runners        | `/v1/runners...`, `/v1/projects/:id/runners...` | Org key with `tasks:run`; project tasks: key or session |
| Integrations        | `/v1/projects/:id/integrations...`              | Session only                                            |

## Authentication

Two credential types are accepted where noted:

- **Organization API key** — `Authorization: Bearer <PROVON_API_KEY>`; acts on every project in
  the organization. Project-attributed routes need an explicit project target (path or
  `x-provon-project-id` header).
- **Project-scoped API key** — `Authorization: Bearer <PROVON_API_KEY>`; restricted to its one
  project and rejects a mismatched `:projectId`.
- **Workbench session** — AuthJS cookie; requires the organization or project role permission for
  the action.

Collection reads, project-qualified Rules/guides/memory routes, and guardrail-profile routes accept
API keys with the matching capability. Organization settings-management routes under
`/v1/organizations/:organizationId/...` require a signed-in human actor: a bearer key receives
`401 UNAUTHORIZED` ("workspace session required"). See
[Authentication](./authentication.md) for the full capability vocabulary.

## Authorization matrix

| Operation                     | API-key capability                          | Session permission                                     | Key reachable?                                                                       |
| ----------------------------- | ------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| List organizations            | `workspace:read`                            | user-scoped                                            | Yes (returns the key's org, role `VIEWER`)                                           |
| Create organization           | —                                           | user actor with create rights                          | No — API keys rejected                                                               |
| List projects                 | `workspace:read`                            | user-scoped                                            | Yes (organization keys see every org project; project-scoped keys see their project) |
| Create project                | `workspace:write` checked first             | `organization:projects:create`                         | **No** — key actor fails the org-membership check with `403`                         |
| Read/update/delete project    | —                                           | `project:read` / `project:update` / `project:delete`   | No                                                                                   |
| Manage project members        | —                                           | `project:members:write`                                | No                                                                                   |
| Manage organization API keys  | —                                           | `organization:read` / `organization:update`            | No                                                                                   |
| Manage Gateway/model settings | —                                           | `organization:read` / `organization:update`            | No                                                                                   |
| Read/write unified Rules      | `rules:read` / `rules:write`                | `organization:read`/`update` · `project:read`/`update` | Yes (project-qualified routes)                                                       |
| Read/write guardrail profile  | `rules:read`/`guard:invoke` · `rules:write` | `organization:read`/`update` · `project:read`/`update` | Yes (project-qualified routes)                                                       |
| Manage integrations           | —                                           | `project:update`                                       | No                                                                                   |

> [!WARNING]
> `POST /v1/projects` checks `workspace:write` first, but then applies
> `assertOrganizationProjectCreateAllowed`: only a user actor with org role `MEMBER` or above (or a
> system owner) passes. A bearer API key always fails this check, even with `workspace:write`.
> `POST /v1/organizations` likewise requires a signed-in user or user-bound access token. Provisioning
> for machine onboarding uses the session-backed `/v1/workspace/provision` route.

## Organizations

| Method   | Path                                                          | Purpose                      | Credential                        |
| -------- | ------------------------------------------------------------- | ---------------------------- | --------------------------------- |
| `GET`    | `/v1/organizations`                                           | List actor organizations     | Session or key (`workspace:read`) |
| `POST`   | `/v1/organizations`                                           | Create organization (`name`) | Session/user token only           |
| `GET`    | `/v1/organizations/:organizationId`                           | Read one organization        | Session                           |
| `PATCH`  | `/v1/organizations/:organizationId`                           | Update `name` and/or `slug`  | Session                           |
| `POST`   | `/v1/organizations/:organizationId/invitations`               | Invite member                | Session                           |
| `DELETE` | `/v1/organizations/:organizationId/invitations/:invitationId` | Revoke invitation            | Session                           |
| `POST`   | `/v1/organization-invitations/:token/accept`                  | Accept invitation            | Session                           |
| `PATCH`  | `/v1/organizations/:organizationId/members/:memberId`         | Set member role              | Session                           |
| `DELETE` | `/v1/organizations/:organizationId/members/:memberId`         | Remove member                | Session                           |

Member roles are `OWNER` · `ADMIN` · `MEMBER` · `VIEWER`.

```bash
curl -X POST "$PROVON_API_URL/organizations" \
  -H "Authorization: Bearer $SESSION_OR_USER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "Acme AI"}'
```

## Projects

| Method   | Path                                      | Purpose                                          | Credential                                    |
| -------- | ----------------------------------------- | ------------------------------------------------ | --------------------------------------------- |
| `GET`    | `/v1/projects`                            | List projects; optional `?organizationId=`       | Session or key (`workspace:read`)             |
| `POST`   | `/v1/projects`                            | Create project                                   | Session/user token (key rejected; see matrix) |
| `GET`    | `/v1/projects/:projectId`                 | Read one project                                 | Session                                       |
| `PATCH`  | `/v1/projects/:projectId`                 | Update project                                   | Session                                       |
| `DELETE` | `/v1/projects/:projectId`                 | Delete project                                   | Session                                       |
| `PUT`    | `/v1/projects/:projectId/members/:userId` | Set member role                                  | Session                                       |
| `DELETE` | `/v1/projects/:projectId/members/:userId` | Remove member                                    | Session                                       |
| `GET`    | `/v1/projects/:projectId/setup-status`    | Setup summary (masked first key + Gateway state) | Session                                       |

Create body: `organizationId` (required), `name` (required), optional `description`. Session callers
may pass `createDefaultApiKey: true` to also issue the organization's default organization API key
(`Default API key`) when the organization has no active organization-scoped key, and receive its
plaintext `apiKey` once in the response; a key-issuing failure never rolls the project back.
Success returns `201` with the project record.

```bash
curl -X POST "$PROVON_API_URL/projects" \
  -H "Cookie: $PROVON_WORKBENCH_COOKIE" \
  -H "Content-Type: application/json" \
  -d '{"organizationId": "org_...", "name": "Production agents"}'
```

## API keys

API keys belong to the organization: `scope: "org"` keys (the default) reach every project in it,
and `scope: "project"` keys are restricted to one project. All key routes are session-only; a key
cannot mint or manage itself.

| Method   | Path                                                                         | Purpose                              |
| -------- | ---------------------------------------------------------------------------- | ------------------------------------ |
| `GET`    | `/v1/organizations/:organizationId/api-keys`                                 | List organization keys               |
| `POST`   | `/v1/organizations/:organizationId/api-keys`                                 | Create key (`201`; full secret once) |
| `PATCH`  | `/v1/organizations/:organizationId/api-keys/:keyId`                          | Rename (`name`; `null` clears)       |
| `DELETE` | `/v1/organizations/:organizationId/api-keys/:keyId`                          | Revoke                               |
| `POST`   | `/v1/organizations/:organizationId/api-keys/:keyId/usage-policies`           | Create usage policy (`201`)          |
| `PATCH`  | `/v1/organizations/:organizationId/api-keys/:keyId/usage-policies/:policyId` | Update policy                        |
| `DELETE` | `/v1/organizations/:organizationId/api-keys/:keyId/usage-policies/:policyId` | Delete policy                        |

The project-qualified routes (`/v1/projects/:projectId/api-keys...`) remain as a project-context
entry point and operate on the organization owning the project.

Create body: `name` (string or `null`), optional `capabilities` — any subset of the
[capability vocabulary](./authentication.md#api-keys); unknown strings return `400` — and optional
`scope` (`org` default, or `project`). `projectId` is required only for project-scoped keys and
must belong to the organization; organization-scoped keys must not set it. Omit `capabilities` for
the ten-capability default set.

```bash
curl -X POST "$PROVON_API_URL/organizations/$ORGANIZATION_ID/api-keys" \
  -H "Cookie: $PROVON_WORKBENCH_COOKIE" \
  -H "Content-Type: application/json" \
  -d '{ "name": "CI ingest key", "scope": "project", "projectId": "'"$PROJECT_ID"'", "capabilities": ["telemetry:ingest", "telemetry:read"] }'
```

### Usage policy fields

| Field                 | Type     | Rules                                                                                            |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `metric`              | enum     | `requests` · `tokens` · `cost_usd`                                                               |
| `mode`                | enum     | `rate_limit` · `budget`                                                                          |
| `limitValue`          | number   | Positive                                                                                         |
| `windowPolicy`        | enum     | `minute` · `hour` · `day` · `week` · `month` · `quarter` · `year` · `custom` · `lifetime`        |
| `customWindowSeconds` | integer? | Required positive integer when `windowPolicy=custom`; rejected/ignored as null for other windows |
| `model`               | string?  | Scope to one model name; empty/whitespace rejected                                               |
| `enabled`             | boolean? | Defaults to `true` on create                                                                     |

## Gateway settings

Gateway settings are organization configuration shared by every project in the organization:
provider keys, model policies, auto-router, observability, and pause/resume. Enforce/guide/learn
**Rules** live in the unified Rules store below. Auto Router (`model: "auto"`) is enabled unless
the organization stores `autoRouter.enabled: false`; it is ready to route as soon as at least one
chat-capable model is configured.

| Method   | Path                                                           | Purpose                                                                                 |
| -------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `GET`    | `/v1/organizations/:organizationId/gateway/settings`           | Read settings                                                                           |
| `PUT`    | `/v1/organizations/:organizationId/gateway/settings`           | Replace settings                                                                        |
| `DELETE` | `/v1/organizations/:organizationId/gateway/settings`           | Delete settings                                                                         |
| `POST`   | `/v1/organizations/:organizationId/gateway/model-policies`     | Merge model policies                                                                    |
| `POST`   | `/v1/organizations/:organizationId/gateway/auto-router`        | Update auto-router config                                                               |
| `GET`    | `/v1/organizations/:organizationId/gateway/guardrails`         | Guardrail profile (`rules`, `parallelChecks`, `evidenceCapture`, `onEvaluationFailure`) |
| `PUT`    | `/v1/organizations/:organizationId/gateway/guardrails`         | Replace the whole profile; returns the updated profile                                  |
| `POST`   | `/v1/organizations/:organizationId/gateway/guardrails/dry-run` | Test rules without saving                                                               |
| `POST`   | `/v1/organizations/:organizationId/gateway/observability`      | Observability slice (`traceCapture.mode`, check filters)                                |
| `POST`   | `/v1/organizations/:organizationId/gateway/pause`              | Pause Gateway for the organization                                                      |
| `POST`   | `/v1/organizations/:organizationId/gateway/resume`             | Resume Gateway                                                                          |

Organization routes are session-backed (`organization:read` / `organization:update`). The
project-qualified guardrail profile routes (`GET`/`PUT`/`POST .../dry-run`) remain as API-key entry
points and write the same organization profile: `GET`/dry-run accept `rules:read` or
`guard:invoke` (sessions need `project:read`); `PUT` requires `rules:write` (sessions need
`project:update`).

Project-qualified gateway paths remain for the guardrail profile routes above, catalog GETs
(`/v1/projects/:projectId/gateway/{providers,model-selection,capability-matrix,provider-keys}`),
and model prices below. Organization-scoped catalog and provider-key routes under
`/v1/organizations/:organizationId/gateway/...` and public `/v1/gateway/...` routes mirror them.

Dry-run body: required `direction` (`input` · `output`), `sample`; optional `posture`
(`enforce` default · `audit`), temporary `guardrails` draft (normalized but not persisted), plus
preview fields `endpoint` (`chat-completions` · `responses` · `messages`), `requestBody`, `target`
(`input` · `output` · `tool_call` · `tool_result`), `toolName` (required for tool targets), and
`expected` (`allow` · `block`). Invalid direction/posture/sample return `400` with
`INVALID_GUARDRAIL_DIRECTION`, `INVALID_GUARDRAIL_POSTURE`, `INVALID_GUARDRAIL_SAMPLE`, or
`INVALID_GUARDRAIL_RULE`.

## Unified Rules

All rule configuration is stored in the unified `rules` / `rule_family_settings` tables and belongs
to the organization — one Rules document applies to every project in it. The three families name the
guarantee the platform provides and use the same owner ids in storage, PATCH routing, and
`GET /rules`:

- `enforce` — synchronous guardrails that allow, deny, ask, or redact on the request/tool path.
- `guide` — guides delivered to agents as session context or a skill document.
- `learn` — memory extraction from settled conversations.

Organization routes are session-backed (`organization:read` / `organization:update`).
Project-qualified routes resolve the project's organization and accept a key with `rules:read` /
`rules:write`, or a session with `project:read` / `project:update`.

| Method   | Path                                                              | Purpose                                                                                      |
| -------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET`    | `/v1/organizations/:organizationId/rules`                         | Full document: `{ enforce: { settings, rules }, guide: { rules }, learn: { rules } }`        |
| `GET`    | `/v1/organizations/:organizationId/rules/:ruleId`                 | One view `{ owner, revision, rule }`                                                         |
| `POST`   | `/v1/organizations/:organizationId/rules`                         | Create a custom guide (`owner: "guide"`, `configuration`); returns `201 { revision, rule }`  |
| `PATCH`  | `/v1/organizations/:organizationId/rules/:ruleId`                 | Update one rule; parser selected by stored `owner`                                           |
| `DELETE` | `/v1/organizations/:organizationId/rules/:ruleId`                 | Delete a custom guide; built-in guides cannot be deleted                                     |
| `PUT`    | `/v1/organizations/:organizationId/rules/family-settings/enforce` | Replace the enforce `GuardrailConfig` (failure policy, capture toggles, `parallelChecks`, …) |
| `POST`   | `/v1/organizations/:organizationId/rules/reset`                   | Restore every built-in rule and family setting to defaults (custom guides are kept)          |

The same paths exist under `/v1/projects/:projectId/rules...` for project-context callers; they
operate on the project's organization.

`GET /rules` provisions the built-in catalog on first open and returns three partitions:

```json
{
  "enforce": {
    "settings": { "evidenceCapture": {} },
    "rules": [{ "id": "provon.guard.pii", "enabled": true, "config": {} }]
  },
  "guide": {
    "rules": [
      {
        "id": "gudf…",
        "key": "file-naming",
        "status": "enabled",
        "configuration": { "include": ["src/**/*.ts"], "convention": "kebab-case" }
      },
      {
        "id": "gudf…",
        "key": "custom",
        "status": "enabled",
        "configuration": {
          "key": "custom",
          "title": "Release notes",
          "instruction": "Summarize user-visible changes.",
          "include": ["docs/**/*.md"],
          "exclude": []
        }
      }
    ]
  },
  "learn": { "rules": [{ "id": "memr_…", "status": "enabled", "configuration": {} }] }
}
```

### PATCH by owner

Every PATCH accepts an optional integer `expectedRevision` for optimistic concurrency and returns
`{ "revision": 4, "rule": { … } }`.

| Owner     | Accepted body fields                                                                       | Notes                                                                                 |
| --------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `enforce` | `enabled` (boolean), `priority` (integer or `null`), `config` (object), `expectedRevision` | At least one of the three config fields required                                      |
| `guide`   | `status` (`enabled`/`disabled`), `configuration` (object), `expectedRevision`              | Built-in or custom guide; `configuration` merges over stored config and is normalized |
| `learn`   | `status` (`enabled`/`disabled`), `configuration` (object), `expectedRevision`              | Memory rule settings; records are managed via the [Memory API](./memories.md)         |

Guide `configuration` carries per-guide fields: built-in `file-naming` (`include`, `exclude`,
`convention`, `regex`), `required-files` (`files`), `docs-terminology` (`include`, `terms`,
`caseSensitive`), `docs-structure` (`include`, `requiredHeadings`), `ui-visual` (`include`,
`rubric`), and custom (`title`, `instruction`, `include`, `exclude`). Only custom guides can be
created with `POST /rules` (`owner: "guide"`); built-in guides are provisioned with the catalog
and can only be patched or reset. See [Guide configuration](../guides/configuration.md) for the
full shapes and defaults.

Memory `configuration` keys:

| Key               | Shape                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `focusPoints`     | string array of what is worth remembering (up to 200 entries, each ≤ 200 chars); empty falls back to recommended defaults |
| `extractionModel` | extraction-model ref, or `null` to route through Auto Router                                                              |

An omitted/empty `focusPoints` list restores the recommended starting set rather than disabling
extraction; disable the rule via `status: disabled` instead.

Learn rules extract durable facts from settled conversations; the extracted records and their
lifecycle are documented in [Memory API](./memories.md) and [memory rules](../memory/rules.md).
There is no `family-settings/learn` PUT; learn settings are per-rule PATCH only.

Errors: unknown rule → `404 RULE_NOT_FOUND`; invalid body → `400 INVALID_RULE_REQUEST`; stale
revision → `409 RULE_REVISION_CONFLICT`; unknown family owner on PUT → `404 UNKNOWN_RULE_FAMILY`.

### Guide routes

- `GET /v1/guides/context` — `guides:read`; renders the enabled guides for the API key's
  organization as agent context and skill.
- `GET /v1/projects/:projectId/guides/context` — `guides:read` or session `project:read`; renders
  the enabled guides as agent context/skill for the project's organization.
- `GET /v1/organizations/:organizationId/guides/context` — session-only organization twin.

See the [Guides API](./guides.md).

## Tasks and runners

Tasks remain project work items under `/v1/projects/:projectId/tasks...`. A **task runner** is one
coding agent on one device in one organization (`TaskRunner.organization_id`): it is isolated to
its organization and can claim queued runs across every project in it. Runner routes derive
the organization from an **organization-scoped API key** with `tasks:run`.

| Method | Path                               | Purpose                                                |
| ------ | ---------------------------------- | ------------------------------------------------------ |
| `POST` | `/v1/runners/register`             | Register a runner                                      |
| `POST` | `/v1/runners/:runnerId/heartbeat`  | Heartbeat and receive cancel requests                  |
| `POST` | `/v1/runners/:runnerId/deregister` | Mark the runner offline                                |
| `POST` | `/v1/runners/:runnerId/runs/claim` | Claim queued runs across the organization              |
| `GET`  | `/v1/projects/:projectId/runners`  | List the organization's runners available to a project |

Each claimed run carries its `project_id`. The runner reports through the project-scoped run
lifecycle routes, which accept a project-targeted key with `tasks:run` (or a session with project
write permission):

| Method | Path                                                                              |
| ------ | --------------------------------------------------------------------------------- |
| `POST` | `/v1/projects/:projectId/runners/:runnerId/runs/:runId/start`                     |
| `POST` | `/v1/projects/:projectId/runners/:runnerId/runs/:runId/messages`                  |
| `POST` | `/v1/projects/:projectId/runners/:runnerId/runs/:runId/complete`                  |
| `POST` | `/v1/projects/:projectId/runners/:runnerId/runs/:runId/fail`                      |
| `POST` | `/v1/projects/:projectId/runners/:runnerId/runs/:runId/question`                  |
| `POST` | `/v1/projects/:projectId/runners/:runnerId/runs/:runId/cancel-ack`                |
| `GET`  | `/v1/projects/:projectId/runners/:runnerId/runs/:runId/attachments/:attachmentId` |

Task source folders stay per project and device:

| Method | Path                                     | Purpose                                                           |
| ------ | ---------------------------------------- | ----------------------------------------------------------------- |
| `GET`  | `/v1/projects/:projectId/source-folders` | List project folders bound to each runner computer (`tasks:read`) |
| `PUT`  | `/v1/projects/:projectId/source-folders` | Replace folders for one `device_id` (project admin session)       |

Creating a project task selects one of the organization's runners and snapshots that project's bound
folders for its device. A browser-login `provon runner start` profile creates organization-scoped
keys (`scope: "org"`) through `POST /v1/organizations/:organizationId/api-keys` for the runner
(`tasks:run`) and task agent (`guard:invoke`, `telemetry:ingest`, `memory:read`, `guides:read`).

Task views include `queued_follow_ups`. While a run is queued or working, follow-ups are queued and
the oldest becomes the next run (and a team comment) when the active run completes:

| Method   | Path                                                                      | Purpose                                            |
| -------- | ------------------------------------------------------------------------- | -------------------------------------------------- |
| `POST`   | `/v1/projects/:projectId/tasks/:taskId/queued-follow-ups`                 | Queue a follow-up (`text`, optional images)        |
| `PATCH`  | `/v1/projects/:projectId/tasks/:taskId/queued-follow-ups/:followUpId`     | Edit a queued follow-up (`text`)                   |
| `DELETE` | `/v1/projects/:projectId/tasks/:taskId/queued-follow-ups/:followUpId`     | Remove a queued follow-up                          |
| `POST`   | `/v1/projects/:projectId/tasks/:taskId/queued-follow-ups/:followUpId/run` | Start a queued follow-up now when no run is active |

Posting a queued follow-up, continuing a task, requesting changes, or answering a task question
accepts an optional `runner_id` with `model` and `reasoning_effort` for the next run. The runner
must be on the same device as the previous runner. Queued follow-ups retain this choice in
`selection` until dispatched.

`GET /v1/projects/:projectId/tasks` accepts `status`, `query` (matches prompt, comments, and
question answers), `limit`, and an opaque `cursor`, returning `{ tasks, next_cursor }`. Task lists
are ordered by attention: `needs_input`, `review`, `working`, `queued`, then closed tasks.

`GET /v1/projects/:projectId/tasks/:taskId/messages` returns one run (`run_id`, default latest),
or every run in chronological order with `all_runs=true`. `POST .../continue` also reopens an
accepted or canceled task with a new run. `GET /v1/projects/:projectId/tasks/:taskId/events`
streams task, message, and `done` events over SSE until the task is closed.

## Integrations

Project connectors link model and artifact sources. All routes are session-backed.

| Method   | Path                                                       | Purpose                                       |
| -------- | ---------------------------------------------------------- | --------------------------------------------- |
| `GET`    | `/v1/projects/:projectId/integrations`                     | List configured connectors                    |
| `PUT`    | `/v1/projects/:projectId/integrations/:kind`               | Create/update (`enabled`, `config`, `secret`) |
| `PATCH`  | `/v1/projects/:projectId/integrations/:kind`               | Toggle (`enabled` required boolean)           |
| `DELETE` | `/v1/projects/:projectId/integrations/:kind`               | Delete connector                              |
| `GET`    | `/v1/projects/:projectId/integrations/:kind/authorize`     | Start OAuth (redirects)                       |
| `GET`    | `/v1/integrations/:kind/callback`                          | OAuth callback                                |
| `GET`    | `/v1/projects/:projectId/integrations/github`              | GitHub status `{configured, connected}`       |
| `GET`    | `/v1/projects/:projectId/integrations/github/repositories` | List GitHub repositories                      |

Connector kinds: `github`, `gitlab`, `linear`, `jira`, and `huggingface` (model/artifact source).
Invalid kinds return a validation error; toggling a missing connector returns
`404 CONNECTOR_NOT_FOUND`.

## Account and workspace setup

Session-backed routes used by onboarding and account management.

| Method  | Path                              | Purpose                             |
| ------- | --------------------------------- | ----------------------------------- |
| `GET`   | `/v1/account`                     | Read current account settings       |
| `PATCH` | `/v1/account`                     | Update account settings             |
| `POST`  | `/v1/account/session-revocations` | Revoke all other sessions           |
| `GET`   | `/v1/workspace`                   | Read workspace summary              |
| `GET`   | `/v1/workspace-initialization`    | Default onboarding organization     |
| `PUT`   | `/v1/workspace-initialization`    | Ensure initial workspace            |
| `POST`  | `/v1/workspace/provision`         | Provision first project and API key |

## Errors

Workspace errors use the common envelope:

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "actor cannot create projects in organization",
    "details": {}
  }
}
```

| Status | Meaning                                                                                 |
| ------ | --------------------------------------------------------------------------------------- |
| `400`  | Validation error or missing required field (e.g. invalid capability, bad window policy) |
| `401`  | Missing/invalid credential, or session required for a bearer key                        |
| `403`  | Credential lacks capability or role permission                                          |
| `404`  | Organization, project, key, member, rule, or connector missing                          |
| `409`  | Conflict (duplicate slug, active invitation, stale `expectedRevision`)                  |

## Related

- [Authentication](./authentication.md) · [API overview](./index.md)
- [Guardrail Evaluation](./guardrail-evaluation.md) · [Memory API](./memories.md) ·
  [Guides API](./guides.md) · [Model Pricing](./model-pricing.md)
- [Memory rules](../memory/rules.md) · [Playground API](./playground.md)
