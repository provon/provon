---
description: Workspace API reference — organizations, projects, project API keys and usage policies, Gateway model settings, the unified Rules document (guardrails, checks, memory), integrations, and setup routes.
updated: 2026-12-19
---

# Workspace API

The Workspace API manages organizations, projects, project API keys, members, Gateway/model settings,
the unified Rules document, and integrations. Most routes are project-qualified
(`/v1/projects/:projectId/...`). Base URL: `https://<your-provon-api-origin>/v1` (local:
`http://127.0.0.1:3000/v1`).

| Domain              | Routes                             | Credential                                     |
| ------------------- | ---------------------------------- | ---------------------------------------------- |
| Organizations       | `/v1/organizations...`             | Collection read: key; rest: session            |
| Projects            | `/v1/projects...`                  | List/read: key or session; management: session |
| API keys & policies | `/v1/projects/:id/api-keys...`     | Session only                                   |
| Gateway settings    | `/v1/projects/:id/gateway...`      | Session, except guardrail profiles             |
| Rules               | `/v1/projects/:id/rules...`        | Key `rules:*` or session `project:*`           |
| Integrations        | `/v1/projects/:id/integrations...` | Session only                                   |

## Authentication

Two credential types are accepted where noted:

- **Project API key** — `Authorization: Bearer <PROVON_API_KEY>`; selects one project. On
  project-qualified routes the key must match `:projectId`.
- **Workbench session** — AuthJS cookie; requires the role permission for the action.

The org/project **collection reads** and the Rules/guardrail-profile routes accept API keys with
the matching capability. All other organization, membership, key, and settings-management routes
require a signed-in human actor; a bearer key receives `401 UNAUTHORIZED` ("workspace session
required") or `403`. See [Authentication](./authentication.md) for the full capability vocabulary.

## Authorization matrix

| Operation                     | API-key capability                          | Session permission                                   | Key reachable?                                               |
| ----------------------------- | ------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| List organizations            | `workspace:read`                            | user-scoped                                          | Yes (returns the key's org, role `VIEWER`)                   |
| Create organization           | —                                           | user actor with create rights                        | No — project keys rejected                                   |
| List projects                 | `workspace:read`                            | user-scoped                                          | Yes (returns the key's project)                              |
| Create project                | `workspace:write` checked first             | `organization:projects:create`                       | **No** — key actor fails the org-membership check with `403` |
| Read/update/delete project    | —                                           | `project:read` / `project:update` / `project:delete` | No                                                           |
| Manage project members        | —                                           | `project:members:write`                              | No                                                           |
| Manage project API keys       | —                                           | `project:apiKeys:write`                              | No                                                           |
| Manage Gateway/model settings | —                                           | `project:update`                                     | No (guardrail profiles excepted)                             |
| Read/write unified Rules      | `rules:read` / `rules:write`                | `project:read` / `project:update`                    | Yes                                                          |
| Read/write guardrail profile  | `rules:read`/`guard:invoke` · `rules:write` | `project:read` · `project:update`                    | Yes                                                          |
| Manage integrations           | —                                           | `project:update`                                     | No                                                           |

> [!WARNING]
> `POST /v1/projects` checks `workspace:write` first, but then applies
> `assertOrganizationProjectCreateAllowed`: only a user actor with org role `MEMBER` or above (or a
> system owner) passes. A project API key always fails this check, even with `workspace:write`.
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

Create body: `organizationId` (required), `name` (required), optional `description`. Success returns
`201` with the project record.

```bash
curl -X POST "$PROVON_API_URL/projects" \
  -H "Cookie: $PROVON_WORKBENCH_COOKIE" \
  -H "Content-Type: application/json" \
  -d '{"organizationId": "org_...", "name": "Production agents"}'
```

## Project API keys

All key routes are session-only; a key cannot mint or manage itself.

| Method   | Path                                                               | Purpose                              |
| -------- | ------------------------------------------------------------------ | ------------------------------------ |
| `GET`    | `/v1/projects/:projectId/api-keys`                                 | List keys                            |
| `POST`   | `/v1/projects/:projectId/api-keys`                                 | Create key (`201`; full secret once) |
| `PATCH`  | `/v1/projects/:projectId/api-keys/:keyId`                          | Rename (`name`; `null` clears)       |
| `DELETE` | `/v1/projects/:projectId/api-keys/:keyId`                          | Revoke                               |
| `POST`   | `/v1/projects/:projectId/api-keys/:keyId/usage-policies`           | Create usage policy (`201`)          |
| `PATCH`  | `/v1/projects/:projectId/api-keys/:keyId/usage-policies/:policyId` | Update policy                        |
| `DELETE` | `/v1/projects/:projectId/api-keys/:keyId/usage-policies/:policyId` | Delete policy                        |

Create body: `name` (string or `null`) and optional `capabilities` — any subset of the
[capability vocabulary](./authentication.md#project-api-keys); unknown strings return `400`. Omit
`capabilities` for the ten-capability default set.

```bash
curl -X POST "$PROVON_API_URL/projects/$PROJECT_ID/api-keys" \
  -H "Cookie: $PROVON_WORKBENCH_COOKIE" \
  -H "Content-Type: application/json" \
  -d '{ "name": "CI ingest key", "capabilities": ["telemetry:ingest", "telemetry:read"] }'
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

Gateway settings own the Gateway slices: provider keys, model policies, auto-router, and
observability. Guardrails/checks/memory **Rules** live in the unified Rules store below.
Auto Router (`model: "auto"`) is enabled unless a project stores `autoRouter.enabled: false`;
it is ready to route as soon as at least one chat-capable model is configured.

| Method   | Path                                                 | Purpose                                                                                 |
| -------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `GET`    | `/v1/projects/:projectId/gateway/settings`           | Read settings                                                                           |
| `PUT`    | `/v1/projects/:projectId/gateway/settings`           | Replace settings                                                                        |
| `DELETE` | `/v1/projects/:projectId/gateway/settings`           | Delete settings                                                                         |
| `POST`   | `/v1/projects/:projectId/gateway/model-policies`     | Merge model policies                                                                    |
| `POST`   | `/v1/projects/:projectId/gateway/auto-router`        | Update auto-router config                                                               |
| `GET`    | `/v1/projects/:projectId/gateway/guardrails`         | Guardrail profile (`rules`, `parallelChecks`, `evidenceCapture`, `onEvaluationFailure`) |
| `PUT`    | `/v1/projects/:projectId/gateway/guardrails`         | Replace the whole profile; returns the updated profile                                  |
| `POST`   | `/v1/projects/:projectId/gateway/guardrails/dry-run` | Test rules without saving                                                               |
| `POST`   | `/v1/projects/:projectId/gateway/observability`      | Observability slice (`traceCapture.mode`, check filters)                                |
| `POST`   | `/v1/projects/:projectId/gateway/pause`              | Pause Gateway for the project                                                           |
| `POST`   | `/v1/projects/:projectId/gateway/resume`             | Resume Gateway                                                                          |

The profile endpoints are compatibility views over the unified Rules store. `GET`/dry-run accept
`rules:read` or `guard:invoke` (sessions need `project:read`); `PUT` requires `rules:write`
(sessions need `project:update`).

Dry-run body: required `direction` (`input` · `output`), `sample`; optional `posture`
(`enforce` default · `audit`), temporary `guardrails` draft (normalized but not persisted), plus
preview fields `endpoint` (`chat-completions` · `responses` · `messages`), `requestBody`, `target`
(`input` · `output` · `tool_call` · `tool_result`), `toolName` (required for tool targets), and
`expected` (`allow` · `block`). Invalid direction/posture/sample return `400` with
`INVALID_GUARDRAIL_DIRECTION`, `INVALID_GUARDRAIL_POSTURE`, `INVALID_GUARDRAIL_SAMPLE`, or
`INVALID_GUARDRAIL_RULE`.

## Unified Rules

All rule configuration — synchronous enforcement, asynchronous checks, and memory extraction — is
stored in the unified `rules` / `rule_family_settings` tables. Auth: key with `rules:read` /
`rules:write`, or session with `project:read` / `project:update`.

| Method  | Path                                                       | Purpose                                                                                         |
| ------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET`   | `/v1/projects/:projectId/rules`                            | Full document: `{ guardrails: { settings, rules }, checks: { rules }, memory: { rules } }`      |
| `GET`   | `/v1/projects/:projectId/rules/:ruleId`                    | One view `{ owner, revision, rule }`                                                            |
| `PATCH` | `/v1/projects/:projectId/rules/:ruleId`                    | Update one rule; parser selected by stored `owner`                                              |
| `PUT`   | `/v1/projects/:projectId/rules/family-settings/guardrails` | Replace the guardrails `GuardrailConfig` (failure policy, capture toggles, `parallelChecks`, …) |
| `PUT`   | `/v1/projects/:projectId/rules/family-settings/checks`     | Replace check settings (currently `scheduling`)                                                 |
| `POST`  | `/v1/projects/:projectId/rules/reset`                      | Restore every built-in rule and family setting to defaults                                      |

`GET /rules` provisions the built-in catalog on first open and returns three partitions:

```json
{
  "guardrails": {
    "settings": { "evidenceCapture": {} },
    "rules": [{ "id": "provon.guard.pii", "enabled": true, "config": {} }]
  },
  "checks": {
    "rules": [
      { "id": "ckrl_…", "key": "runtime-reliability", "status": "enabled", "configuration": {} }
    ]
  },
  "memory": { "rules": [{ "id": "memr_…", "status": "enabled", "configuration": {} }] }
}
```

### PATCH by owner

Every PATCH accepts an optional integer `expectedRevision` for optimistic concurrency and returns
`{ "revision": 4, "rule": { … } }`.

| Owner        | Accepted body fields                                                                       | Notes                                                                         |
| ------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `guardrails` | `enabled` (boolean), `priority` (integer or `null`), `config` (object), `expectedRevision` | At least one of the three config fields required                              |
| `checks`     | `status` (`enabled`/`disabled`), `configuration` (object), `expectedRevision`              | `configuration` merges over stored config and is normalized                   |
| `memory`     | `status` (`enabled`/`disabled`), `configuration` (object), `expectedRevision`              | Memory rule settings; records are managed via the [Memory API](./memories.md) |

Check rule `configuration` keys: `keywords` (string[]), `minSignalScore` /
`minCheckConfidence` (0–1), `reviewModel` (string/null; null routes through Auto Router),
`reviewerDiscoveryPolicy`,
`signalOverrides` (`{ <category>: { enabled?, severity? } }`), `lexicon` (`locales`,
`disableBuiltinIds`, `extraTables`), and `detectorSettings` (empty object only in this build).

Memory `configuration` keys:

| Key               | Shape                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `focusPoints`     | string array of what is worth remembering (up to 200 entries, each ≤ 200 chars); empty falls back to recommended defaults |
| `extractionModel` | extraction-model ref, or `null` to route through Auto Router                                                              |

The five memory kinds (`user_preference`, `project_convention`, `architecture_decision`,
`environment_fact`, `workflow`) are the extractor's output vocabulary, not configuration keys.
An omitted/empty `focusPoints` list restores the recommended starting set rather than disabling
extraction; disable the rule via `status: disabled` instead.

Memory rules extract durable facts from settled conversations; the extracted records and their
lifecycle are documented in [Memory API](./memories.md) and [memory rules](../memory/rules.md).
There is no `family-settings/memory` PUT; memory settings are per-rule PATCH only.

Errors: unknown rule → `404 RULE_NOT_FOUND`; invalid body → `400 INVALID_RULE_REQUEST`; stale
revision → `409 RULE_REVISION_CONFLICT`; unknown family owner on PUT → `404 UNKNOWN_RULE_FAMILY`.

### Checks routes

- `GET /v1/projects/:projectId/checks/rules` and `GET .../checks/rules/:ruleId` —
  `checks:read`.
- `POST .../checks/rules/:ruleId/backfill-requests` and
  `POST /v1/projects/:projectId/checks/analysis-runs` — `checks:write`.

See the [Checks API](./checks.md).

## Integrations

Project connectors link Findings to issue trackers and model/artifact sources. All routes are
session-backed.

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

Connector kinds: `github`, `gitlab`, `linear`, `jira` (issue-trackers / repair handoff) and
`huggingface` (model/artifact source). Invalid kinds return a validation error; toggling a missing
connector returns `404 CONNECTOR_NOT_FOUND`.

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
  [Checks API](./checks.md) · [Findings API](./findings.md) · [Model Pricing](./model-pricing.md)
- [Memory rules](../memory/rules.md) · [Playground API](./playground.md)
