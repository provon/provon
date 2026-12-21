---
description: REST reference for project memories — list, bounded injection context, get, revise, and delete, including query parameters, record shape, and permissions.
updated: 2026-12-19
---

# Memory API

Project-scoped memory records produced by [memory rules](../memory/rules.md). Like guard and trace
routes, every memory route exists in two forms: the **key-derived public path** (`/v1/memories...`,
project taken from the project API key) and the **project-qualified Workbench/session twin**
(`/v1/projects/:projectId/memories...`). Public paths require a project API key; session callers use
the project-qualified path.

| Method   | Public path           | Workbench path                     | Purpose                                   | Capability     |
| -------- | --------------------- | ---------------------------------- | ----------------------------------------- | -------------- |
| `GET`    | `/memories`           | `/projects/:id/memories`           | List/filter memories                      | `memory:read`  |
| `GET`    | `/memories/search`    | `/projects/:id/memories/search`    | Agent retrieval matches                   | `memory:read`  |
| `GET`    | `/memories/context`   | `/projects/:id/memories/context`   | Bounded framed context for injection      | `memory:read`  |
| `POST`   | `/memories/sync`      | `/projects/:id/memories/sync`      | Upsert `MEMORY.md` entries (file↔DB sync) | `memory:write` |
| `GET`    | `/memories/:memoryId` | `/projects/:id/memories/:memoryId` | Fetch one record                          | `memory:read`  |
| `PATCH`  | `/memories/:memoryId` | `/projects/:id/memories/:memoryId` | Revise content, title or lifecycle status | `memory:write` |
| `DELETE` | `/memories/:memoryId` | `/projects/:id/memories/:memoryId` | Forget a memory                           | `memory:write` |

The default project API key includes both `memory:read` and `memory:write`, so the file-first
`MEMORY.md` sync works with the default key. Create a key with an explicit capability set (for
example `memory:read` only) to make it read-only; browser sessions with `project:update` are also
allowed for PATCH/DELETE. Extraction publishes memories automatically; `/sync` is the
file-first authoring path and is fingerprint-idempotent.

## List memories

```bash
curl "$PROVON_API_URL/v1/memories?kind=workflow&q=release&limit=50" \
  -H "Authorization: Bearer $PROVON_API_KEY"
```

| Query param | Rules                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `kind`      | `user_preference` · `project_convention` · `architecture_decision` · `environment_fact` · `workflow` |
| `status`    | `active` · `invalid` · `all`; defaults to `all` for the management list                              |
| `q`         | Keyword search; trimmed, max 200 chars                                                               |
| `limit`     | Default `100`, maximum `200`                                                                         |

Response: `{ "memories": [ Memory, ... ] }`. An unknown `kind` or `status` returns `400
INVALID_MEMORY_REQUEST`.

## Search (agent retrieval)

`GET /memories/search` accepts the same `q`/`kind`/`limit` parameters as the list.
`limit` defaults to `20` and is capped at `100`. Agent retrieval always returns only
`status: "active"` memories; invalidated rows are retained for review but never matched.

## File sync

`POST /memories/sync` upserts statements authored in a local `MEMORY.md` (used by the DSH plugin's
file↔database reconciliation). The default project key includes `memory:write`; a key created with
an explicit read-only capability set cannot push (the plugin then stays pull-only).

```json
{ "entries": [{ "kind": "workflow", "content": "Run the release steps in order." }] }
```

An anchored edit may carry the stable row `id` (`mmem…`) together with its `provon:<id>` source;
the server then updates that row and moves its fingerprint instead of inserting a duplicate.

Response: `{ "created": 1, "updated": 0, "upserted": 1, "synced": [{ "id": "mmem…", "fingerprint": "…" }], "tombstonedFingerprints": [], "conflictedFingerprints": [] }`.
Entries are deduped by `(kind, content)` fingerprint and merge into the matching row. A
fingerprint blocked by a global deletion tombstone is returned in `tombstonedFingerprints`; wording
already owned by another row is returned in `conflictedFingerprints` rather than failing the batch.

## Injection context

```bash
curl "$PROVON_API_URL/v1/memories/context?q=deploy&limit=8" \
  -H "Authorization: Bearer $PROVON_API_KEY"
```

The project-qualified twin `/v1/projects/:projectId/memories/context` returns the same payload for
session callers and explicit project addressing. The SDKs call the key-derived public path by
default.

Returns `{ "memories": [...], "context": "..." }` where `context` is a pre-framed, bounded text
block ready for `additionalContext` or a system-prompt slot. An empty result yields `context: null`.

The block is rendered by one shared injection contract used by every host (the DSH `MEMORY.md`
baseline and the Claude/Cursor hooks), so the frame, humanized kind labels, line shape and
truncation note are identical. Two layers are selectable with `layer`:

- `recall` (default): lean per-turn retrieval. `q` is scored by the shared
  dependency-free lexical ranker (IDF-weighted token overlap with title/topics
  field weights, coverage and an exact-phrase bonus; Latin words plus Han
  unigrams/bigrams). The candidate pool is the most recently updated rows
  (up to 500); `limit` defaults to `8` and is capped at `20`; the block is
  bounded to the recall character budget. Fingerprints already rendered by the
  baseline are excluded so the two blocks never repeat a memory. A recall call
  without `q` returns an empty block: a query-less turn has no relevance signal
  and the baseline already carries the stable core.
- `baseline`: the stable session-start core. No `q` filter; rows order by confidence then recency
  and up to `40` candidates are rendered within the baseline character budget (the same budget the
  DSH frozen snapshot uses). The hook runtime sends `layer=baseline` on `SessionStart` and
  `layer=recall` on `UserPromptSubmit`.

When the budget is exhausted the renderer clips an oversized first entry or appends an
`… N more memories omitted …` note, so truncation is observable rather than silent.

## Get, revise, forget

```bash
# Revise (content must be ≥ 8 characters; title may be null)
curl -X PATCH "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/$MEMORY_ID" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{ "content": "Deploy via pnpm release after CI is green." }'

# Forget
curl -X DELETE "$PROVON_API_URL/v1/projects/$PROJECT_ID/memories/$MEMORY_ID" \
  -H "Authorization: Bearer $PROVON_API_KEY"
# { "deleted": true }
```

`PATCH` accepts any subset of `content` (string, 8–1000 chars after trim), `title` (string ≤ 160
or `null`) and `status` (`active` or `invalid`). Marking a memory `invalid` keeps the row for
review but excludes it from `/search`, `/context` and recall; setting it back to `active`
re-enables it. Editing `content` recomputes the dedup fingerprint; if the new statement already
exists as another memory the API returns `409 MEMORY_CONFLICT`. Unknown ids return `404
MEMORY_NOT_FOUND`; invalid bodies return `400 INVALID_MEMORY_REQUEST`. Deletion is a hard remove
recorded in a fingerprint tombstone, so the exact wording cannot be revived.

## Memory record shape

| Field                     | Type     | Description                                                                   |
| ------------------------- | -------- | ----------------------------------------------------------------------------- |
| `id`                      | string   | Memory id                                                                     |
| `ruleId`                  | string   | Rule that produced the current revision                                       |
| `kind`                    | enum     | One of the five [memory kinds](../memory/index.md#the-five-memory-kinds)      |
| `status`                  | enum     | `active` (default) or `invalid`; invalid rows are hidden from agent retrieval |
| `content`                 | string   | Self-contained statement (max 1000 chars)                                     |
| `title`                   | string?  | Optional short title                                                          |
| `topics`                  | string[] | Search tags (max 12)                                                          |
| `confidence`              | number   | Extractor confidence `0–1`                                                    |
| `fingerprint`             | string   | Content+kind dedup hash                                                       |
| `citations`               | object[] | Up to 8 `{ conversationId, traceId?, spanId?, evidenceRef?, excerpt? }`       |
| `createdAt` / `updatedAt` | number   | Epoch milliseconds                                                            |
| `revision`                | number   | Revision counter                                                              |

## Related

- [Memory overview](../memory/index.md) · [memory rules](../memory/rules.md) ·
  [agent injection](../memory/injection.md)
- [Authentication](./authentication.md) and [API overview](./index.md)
