---
description: REST reference for organization memories — organization and project visibility, list, add, bounded injection context, get, revise, reconcile, and delete, including query parameters, record shape, and permissions.
updated: 2026-12-31
---

# Memory API

Durable shared memory records produced by [memory rules](../memory/rules.md) and curated by the
team. Every memory belongs to an **organization** and carries a `visibility`:

- `org` — available to every project in the organization.
- `project` — consumed only in its origin project (`projectId`).

The admin library lists every memory in the organization regardless of visibility; consumption
filters by visibility. Extraction and reconciliation default to `project` visibility with the
owning `projectId`; manual organization creation defaults to `org`.

Every route exists in three forms:

| Caller / context          | Path                                            | Credential / project                                                          |
| ------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- |
| Organization Workbench    | `/v1/organizations/:organizationId/memories...` | Session (`organization:read` / `organization:update`); lists all org memories |
| Project Workbench / twin  | `/v1/projects/:projectId/memories...`           | Session or API key; scoped to that project's visible memories                 |
| Key-derived public routes | `/v1/memories...`                               | API key with project target (key's project or `x-provon-project-id`)          |

Public paths require an API key; session callers use the organization or project-qualified path.
Project-qualified routes resolve the project's organization and hide memories not visible to the
project (`404 MEMORY_NOT_FOUND`).

| Method   | Public path           | Project path                       | Organization path                                     | Purpose                              | Capability     |
| -------- | --------------------- | ---------------------------------- | ----------------------------------------------------- | ------------------------------------ | -------------- |
| `GET`    | `/memories`           | `/projects/:id/memories`           | `/organizations/:id/memories`                         | List/filter memories                 | `memory:read`  |
| `POST`   | `/memories`           | `/projects/:id/memories`           | `/organizations/:id/memories`                         | Add a memory statement               | `memory:write` |
| `GET`    | `/memories/context`   | `/projects/:id/memories/context`   | `/organizations/:id/memories/context` (`?projectId=`) | Bounded framed context for injection | `memory:read`  |
| `POST`   | `/memories/reconcile` | `/projects/:id/memories/reconcile` | —                                                     | Plan or apply memory reconciliation  | `memory:write` |
| `GET`    | `/memories/:memoryId` | `/projects/:id/memories/:memoryId` | `/organizations/:id/memories/:memoryId`               | Fetch one record                     | `memory:read`  |
| `PATCH`  | `/memories/:memoryId` | `/projects/:id/memories/:memoryId` | `/organizations/:id/memories/:memoryId`               | Revise fields or lifecycle status    | `memory:write` |
| `DELETE` | `/memories/:memoryId` | `/projects/:id/memories/:memoryId` | `/organizations/:id/memories/:memoryId`               | Delete a memory for everyone         | `memory:write` |

Organization list routes return every memory in the organization. Organization context routes
accept `?projectId=` to consume organization-visible memories plus that project's project-visible
memories; without it only organization-visible memories participate. Project and public routes use
the project's consumption scope (organization-visible plus that project's own). Organization create
defaults to `visibility: "org"`; project/public create defaults to `visibility: "project"` with the
route's project.

The default API key includes both `memory:read` and `memory:write`. Create a key with an
explicit capability set (for example `memory:read` only) to make it read-only; browser sessions with
`organization:update` (organization routes) or `project:update` (project routes) are also allowed
for POST/PATCH/DELETE. Extraction publishes memories automatically; POST is the explicit
team-authoring path.

## List memories

```bash
curl "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories?q=release&status=active&limit=50" \
  -H "Authorization: Bearer $PROVON_API_KEY"
```

| Query param | Rules                                                                    |
| ----------- | ------------------------------------------------------------------------ |
| `status`    | `active` · `archived` · `all`; defaults to `all` for the management list |
| `q`         | Keyword substring match over content/topics; trimmed, max 200 chars      |
| `limit`     | Default `100`, maximum `200`                                             |
| `offset`    | Default `0`                                                              |

Response: `{ "memories": [ Memory, ... ] }`, newest-updated first. Organization routes list all
organization memories; project routes list those visible to the project. An unknown `status`
returns `400 INVALID_MEMORY_REQUEST`. Agent callers pass `status=active` to ignore archived rows.

## Add a memory

```bash
curl -X POST "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{ "content": "Run the release steps in dependency order.", "topics": ["release"] }'
# { "memory": Memory }
```

Body fields: `content` (required, 8–1000 chars after trim, secret-looking content rejected),
`topics` (optional string array, max 12), `pinned` (optional boolean, default `false`), optional
`visibility` (`org` or `project`; defaults to the route as described above), and `projectId` for
project-visible memories (required when `visibility` is `project` on an organization route;
defaults to the route's project elsewhere). Fingerprints are unique per visibility scope
(`org` or per `project`): adding a statement that already exists in the same scope returns the
existing row, and adding an archived statement restores it to `active`.

## Injection context

```bash
curl "$PROVON_API_URL/v1/memories/context?limit=40" \
  -H "Authorization: Bearer $PROVON_API_KEY"
```

Returns `{ "memories": [...], "context": "..." }` where `context` is a pre-framed, bounded text
block ready for `additionalContext` or a system-prompt slot, and `memories` are the records
actually represented in the block. An empty result yields `context: null`. Project-targeted routes
include organization-visible and that project's project-visible memories; an organization context
request without `projectId` includes only organization-visible memories.

Active memories are ordered **pinned first**, then newest-updated, and rendered through the one
shared injection contract (header, one bullet per statement, 6,000-character budget,
omission note). `limit` defaults to `40` and is capped at `100`; the character budget may still drop
entries, in which case the block ends with an `… N more memories omitted …` note. There is no query
parameter beyond `limit` (and `projectId` on organization context); agents needing a specific fact
query the list endpoint instead.

## Reconcile memories

```bash
# Dry run (default): validate ops and return the plan without writing
curl -X POST "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/reconcile" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{ "sinceMs": 1798243200000 }'

# Apply the validated plan
curl -X POST "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/reconcile" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{ "apply": true }'
# { "reconciliation": ReconciliationResult }
```

Reconciliation aligns the active library with conversations whose activity falls in the evidence
window. It always runs for one project (public routes need a project target) and creates new
memories with `project` visibility. `apply` defaults to `false`; `sinceMs` is an optional
non-negative Unix timestamp in milliseconds and defaults to 24 hours before the run. The run needs
`memory:write`.

The model sees a bounded snapshot (pinned rows first, then least-recently-updated; up to 200
memories) and a bounded evidence window (newest-first, up to 20 conversations), and may propose
only two ops:

- `create`: a grounded candidate using the extraction candidate shape (`content`,
  `confidence`, `citations` with `conversationId` plus `excerpt`/`evidenceRef`). Confidence must
  clear the 0.6 publishing floor and a citation must ground in the named conversation.
- `archive`: an active memory id with `reason` `duplicate` (requires `duplicateOf`, merging the
  archived row's citations/topics into the kept memory), `superseded`, or `wrong` (both require a
  citation grounded in the window evidence). Pinned memories are never archived; a keeper cannot
  also be archived in the same run.

Per run, at most 10 creates and at most `min(10, max(1, 25% of the snapshot))` archives are
accepted; invalid or stale ops (the memory changed while the model ran) are skipped and reported
in `rejected`, never failing the whole run. Corrections are expressed as archive + create; there is
no in-place rewrite and no delete. Applied runs record a `memory_reconciliation` analysis-run span
on the newest evidence conversation's trace. A runtime without model access returns
`501 MEMORY_RECONCILIATION_UNAVAILABLE`. Archive is reversible through PATCH (`status: "active"`).

## Get, revise, delete

```bash
# Revise (any subset of content, topics, pinned, status, visibility, projectId)
curl -X PATCH "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/$MEMORY_ID" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{ "content": "Deploy via pnpm release after CI is green." }'

# Archive (kept for review, excluded from context) or restore
curl -X PATCH "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/$MEMORY_ID" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{ "status": "archived" }'

# Delete for everyone
curl -X DELETE "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/$MEMORY_ID" \
  -H "Authorization: Bearer $PROVON_API_KEY"
# { "deleted": true }
```

`PATCH` accepts `content` (secret-looking content is rejected), `topics` (string array), `pinned`
(boolean), `status` (`active` or `archived`), and optional `visibility` / `projectId`. Editing
`content` or changing the visibility scope recomputes the fingerprint; if the new statement already
exists in that scope the API returns `409 MEMORY_CONFLICT`. Unknown or project-invisible ids return
`404 MEMORY_NOT_FOUND`; invalid bodies return `400 INVALID_MEMORY_REQUEST`.

`DELETE` permanently removes the memory from the organization library. Use archive when you only
want to stop agents from using a memory; an archived statement is never revived by extraction.

## Memory record shape

| Field                     | Type           | Description                                                    |
| ------------------------- | -------------- | -------------------------------------------------------------- |
| `id`                      | string         | Memory id                                                      |
| `orgId`                   | string         | Owning organization                                            |
| `projectId`               | string \| null | Origin project (`null` for organization-authored org memory)   |
| `visibility`              | enum           | `org` (every project) or `project` (origin project only)       |
| `status`                  | enum           | `active` or `archived`; archived rows are hidden from context  |
| `pinned`                  | boolean        | Injected first and never auto-archived by reconciliation       |
| `content`                 | string         | Self-contained statement (max 1000 chars)                      |
| `topics`                  | string[]       | Search tags (max 12)                                           |
| `fingerprint`             | string         | Content dedup hash (unique per visibility scope)               |
| `citations`               | object[]       | Up to 8 `{ conversationId, traceId?, evidenceRef?, excerpt? }` |
| `createdAt` / `updatedAt` | number         | Epoch milliseconds                                             |

## Related

- [Memory overview](../memory/index.md) · [memory rules](../memory/rules.md) ·
  [agent injection](../memory/injection.md)
- [Authentication](./authentication.md) and [API overview](./index.md)
