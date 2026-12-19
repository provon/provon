---
description: REST reference for project memories — list, bounded injection context, get, revise, and delete, including query parameters, record shape, and permissions.
updated: 2026-12-19
---

# Memory API

Project-scoped memory records produced by [memory rules](../memory/rules.md). All routes are under
`/v1/projects/:projectId/memories` and authenticate with a project API key or session. The project
is derived from the key for project keys; `:projectId` is required for session callers.

| Method   | Path                  | Purpose                                    | Capability     |
| -------- | --------------------- | ------------------------------------------ | -------------- |
| `GET`    | `/memories`           | List/filter memories (all statuses)        | `memory:read`  |
| `GET`    | `/memories/search`    | Agent retrieval: active, unexpired matches | `memory:read`  |
| `GET`    | `/memories/context`   | Bounded framed context for injection       | `memory:read`  |
| `GET`    | `/memories/:memoryId` | Fetch one record                           | `memory:read`  |
| `PATCH`  | `/memories/:memoryId` | Revise content, title, or status           | `memory:write` |
| `DELETE` | `/memories/:memoryId` | Forget a memory                            | `memory:write` |

The default project API key includes `memory:read` but **not** `memory:write`; grant
`memory:write` explicitly to a key for PATCH/DELETE (browser sessions with `project:update` are
also allowed). There is no create endpoint: memories are published by the extraction pipeline,
then edited or removed here.

## List memories

```bash
curl "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories?kind=workflow&status=active&q=release&limit=50" \
  -H "Authorization: Bearer $PROVON_API_KEY"
```

| Query param | Rules                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `kind`      | `user_preference` · `project_convention` · `architecture_decision` · `environment_fact` · `workflow` |
| `status`    | `active` · `superseded` · `expired`                                                                  |
| `q`         | Keyword search; trimmed, max 200 chars                                                               |
| `limit`     | Default `100`, maximum `200`                                                                         |

Response: `{ "memories": [ Memory, ... ] }`. Unknown `kind`/`status` returns `400
INVALID_MEMORY_REQUEST`.

## Search (agent retrieval)

`GET /memories/search` accepts the same `q`/`kind`/`limit` parameters as the list but always
restricts results to `status=active` and unexpired rows, enforcing freshness at read time. The MCP
`search_memories` tool uses this endpoint. `limit` defaults to `20` and is capped at `100`.

## Injection context

```bash
curl "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/context?q=deploy&limit=8" \
  -H "Authorization: Bearer $PROVON_API_KEY"
```

Returns `{ "memories": [...], "context": "..." }` where `context` is a pre-framed, bounded text
block ready for `additionalContext` or a system-prompt slot. Only active, non-expired memories are
included. `limit` defaults to `8` and is capped at `20`; the hook runtime uses `8`. An empty
result yields `context: null`.

## Get, revise, forget

```bash
# Revise (content must be ≥ 8 characters; title may be null; status is optional)
curl -X PATCH "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/$MEMORY_ID" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{ "content": "Deploy via pnpm release after CI is green.", "status": "active" }'

# Forget
curl -X DELETE "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/$MEMORY_ID" \
  -H "Authorization: Bearer $PROVON_API_KEY"
# { "deleted": true }
```

`PATCH` accepts any subset of `content` (string, 8–1000 chars after trim), `title` (string ≤ 160
or `null`), and `status`. Editing `content` recomputes the dedup fingerprint; if the new statement
already exists as another memory the API returns `409 MEMORY_CONFLICT`. Unknown ids return `404
MEMORY_NOT_FOUND`; invalid bodies return `400 INVALID_MEMORY_REQUEST`.

## Memory record shape

| Field                     | Type     | Description                                                              |
| ------------------------- | -------- | ------------------------------------------------------------------------ |
| `id`                      | string   | Memory id                                                                |
| `ruleId`                  | string   | Rule that produced the current revision                                  |
| `kind`                    | enum     | One of the five [memory kinds](../memory/index.md#the-five-memory-kinds) |
| `content`                 | string   | Self-contained statement (max 1000 chars)                                |
| `title`                   | string?  | Optional short title                                                     |
| `topics`                  | string[] | Search tags (max 12)                                                     |
| `confidence`              | number   | Extractor confidence `0–1`                                               |
| `status`                  | enum     | `active` · `superseded` · `expired`                                      |
| `fingerprint`             | string   | Content+kind dedup hash                                                  |
| `citations`               | object[] | Up to 8 `{ conversationId, traceId?, spanId?, evidenceRef?, excerpt? }`  |
| `createdAt` / `updatedAt` | number   | Epoch milliseconds                                                       |
| `expiresAt`               | number?  | Expiry; `null` = no TTL                                                  |
| `revision`                | number   | Revision counter                                                         |

## Related

- [Memory overview](../memory/index.md) · [memory rules](../memory/rules.md) ·
  [agent injection](../memory/injection.md)
- [Authentication](./authentication.md) and [API overview](./index.md)
