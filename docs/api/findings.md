---
description: REST reference for Finding clusters, filter counts and stats, review and resolution updates, and repair handoffs.
updated: 2026-12-19
---

# Findings API

Exposes published Finding clusters, their review and resolution state, and repair work items.
All routes are project-qualified under
`/v1/projects/:projectId/checks` (the checks surface has no public key-only twin).

| Caller            | Read routes    | Mutations        |
| ----------------- | -------------- | ---------------- |
| Project API key   | `checks:read`  | `checks:write`   |
| Signed-in session | `project:read` | `project:update` |

See the [Checks API](./checks.md) to configure, preview, or run checks that can produce Findings.

A Finding is a cluster of one supported failure mechanism observed across conversations. Each
distinct observing conversation gets one row in the bounded `conversationOccurrences` index; review
history is a separate trail. List and detail responses project different shapes from the same stored
cluster: the list omits heavy evidence, anchor, and metadata blobs; the detail includes them.

```mermaid
stateDiagram-v2
  [*] --> unreviewed
  unreviewed --> confirmed: PATCH reviewStatus
  unreviewed --> dismissed: PATCH + dismissalReason
  confirmed --> resolved: PATCH resolutionStatus=resolved
  resolved --> regressed: recurrence
  awaiting_verification --> resolved: handoff sync / verification
  resolved --> unresolved: manual reopen
  dismissed --> [*]
```

`awaiting_verification` and `regressed` are transitioned by handoff sync and recurrence, never by a
manual PATCH.

## Route map

| Method  | Path                                                       | Purpose                                    |
| ------- | ---------------------------------------------------------- | ------------------------------------------ |
| `GET`   | `/findings`                                                | List clusters (lightweight list view)      |
| `GET`   | `/findings/counts`                                         | Filter facet counts                        |
| `GET`   | `/findings/stats`                                          | Time-bucketed volume histogram             |
| `GET`   | `/findings/:findingId`                                     | Full detail with handoff and work item     |
| `PATCH` | `/findings/:findingId`                                     | Update review or resolution state          |
| `GET`   | `/findings/:findingId/work-items`                          | List work items for a Finding              |
| `GET`   | `/findings/:findingId/work-items/:workItemId`              | Read one work item                         |
| `POST`  | `/findings/:findingId/handoffs`                            | Start a repair handoff (creates work item) |
| `POST`  | `/findings/:findingId/handoffs/:handoffId/retry`           | Retry a failed handoff                     |
| `POST`  | `/findings/:findingId/handoffs/:handoffId/abandon`         | Abandon a failed handoff                   |
| `POST`  | `/findings/:findingId/work-items/:workItemId/replacements` | Replace the primary work item              |
| `POST`  | `/findings/:findingId/work-items/:workItemId/sync`         | Pull latest external status                |

## List Findings

```bash
curl --get "$PROVON_API_URL/projects/$PROJECT_ID/checks/findings" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  --data-urlencode "queue=active" --data-urlencode "severity=critical,high" \
  --data-urlencode "limit=100"
```

| Param              | Rules                                                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `queue`            | `active` (not dismissed, not resolved) · `resolved` (not dismissed, resolved) · `ignored` (dismissed)                            |
| `reviewStatus`     | `unreviewed` · `confirmed` · `dismissed`                                                                                         |
| `resolutionStatus` | `unresolved` · `awaiting_verification` · `resolved` · `regressed`                                                                |
| `severity`         | CSV subset of `critical`,`high`,`medium`,`low`,`info`                                                                            |
| `stage`            | CSV subset of `understanding`,`planning`,`execution`,`verification`,`final-answer`,`runtime`                                     |
| `tracker`          | CSV subset of `github`,`gitlab`,`linear`,`jira`,`none`; primary work item provider else current handoff; `none` = not handed off |
| `search`           | Title/summary/cause/fix text; max 200 chars                                                                                      |
| `minCheckScore`    | `0–1`                                                                                                                            |
| `minConfidence`    | `0–1`                                                                                                                            |
| `lastSeenAfter`    | Epoch ms, inclusive lower bound on `lastSeenAt`                                                                                  |
| `lastSeenBefore`   | Epoch ms, exclusive upper bound; must be after `lastSeenAfter`                                                                   |
| `limit`            | `1–500`, default `100`                                                                                                           |
| `cursor`           | Opaque cursor                                                                                                                    |

Ordering: regression priority → severity → impact (distinct-conversation count) → recency → id.

```json
{
  "findings": [
    {
      "id": "fnd_...",
      "clusterFingerprint": "...",
      "fingerprintVersion": "finding-cluster-v1",
      "reviewStatus": "unreviewed",
      "dismissalReason": null,
      "resolutionStatus": "unresolved",
      "severity": "high",
      "observationRole": "independent",
      "causalRelations": [],
      "checkScore": 0.85,
      "checkConfidence": 0.82,
      "title": "Required verification was skipped",
      "summary": "The agent claimed completion without running the required verification.",
      "rootCauseSummary": "The first uncorrected fault is the omitted verification step.",
      "suggestedFix": "Run and report the required verification before claiming completion.",
      "categoryKey": "plan-step-omitted",
      "stage": "execution",
      "categoryLabel": "Plan Step Omitted",
      "admissionSource": "model",
      "firstSeenAt": 1760000000000,
      "lastSeenAt": 1760000000000,
      "conversationOccurrences": [
        {
          "conversationId": "conv_123",
          "latestTraceId": "trace_123",
          "detectionTimestamps": [1760000000000],
          "trimmedDetectionCount": 0
        }
      ],
      "analysisRevision": "drv_...",
      "createdAt": 1760000200000,
      "updatedAt": 1760000200000,
      "reviewedAt": null,
      "resolvedAt": null,
      "regressedAt": null,
      "handoff": null,
      "workItem": null
    }
  ],
  "pagination": { "limit": 100, "nextCursor": null }
}
```

`conversationOccurrences` has one entry per distinct conversation, bounded to the 50 most recent.
`latestTraceId` is `null` when the detection carried no trace. `detectionTimestamps` is deduped and
sorted; `trimmedDetectionCount` counts detections dropped by retention, so the true total is
`trimmedDetectionCount + detectionTimestamps.length`. The list view excludes `evidence`,
`checkAnchor`, `evidenceWindow`, `evidenceSnapshotRevision`, `evidenceThroughMs`,
`metadata`, and `reviewHistory`.

## Counts and stats

`GET /findings/counts` returns facet totals for the same filters; every facet is counted with all
other filters applied, so an option's count is what selecting it would show.

```json
{
  "byQueue": { "all": 12, "active": 8, "resolved": 3, "ignored": 1 },
  "bySeverity": { "critical": 1, "high": 4 },
  "byStage": { "execution": 5, "final-answer": 2 },
  "byTracker": {
    "github": { "total": 4, "inProgress": 2, "toVerify": 1, "failing": 1 },
    "none": { "total": 8, "inProgress": 0, "toVerify": 0, "failing": 0 }
  }
}
```

`byTracker.total` is the facet count. Repair buckets are disjoint and cover only open Findings:
`failing` (handoff creation failed or tracker sync error) → `toVerify` (awaiting verification or
external issue done) → `inProgress` (handoff pending or issue open).

`GET /findings/stats` accepts the same filters plus `range` and returns a non-empty, ascending
time-bucketed histogram (the range falls back to `lastSeenAfter/Before`, then the requested range):

```json
{
  "startMs": 1759900000000,
  "endMs": 1760000000000,
  "bucketMs": 3600000,
  "buckets": [{ "bucketStartMs": 1759900000000, "findingCount": 3, "highSeverityCount": 1 }]
}
```

## Read one Finding

`GET /findings/:findingId` adds the detail-only fields below and returns the current `handoff` and
primary `workItem`.

| Added field                                      | Shape                                                                                    |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `reviewHistory`                                  | `{ id, findingId, reviewStatus, dismissalReason, note, reviewedAt }[]`                   |
| `metadata`                                       | Freeform object                                                                          |
| `checkAnchor`                                    | `{ conversationId, traceId, spanId, stepIndex, quotes: [{ quote }] }`                    |
| `evidence`                                       | `{ ref, kind, title, summary, url, location: { traceId, spanId, stepIndex, quotes } }[]` |
| `evidenceWindow`                                 | `{ startMs, endMs, conversationIds }`                                                    |
| `evidenceSnapshotRevision` / `evidenceThroughMs` | Snapshot revision and coverage watermark                                                 |
| `causalRelations`                                | Edges with `rootFindingId`, `symptomFindingId`, fingerprints, `confidence`               |

`observationRole` is derived from current causal relations: `root` · `symptom` · `independent`.
Only edges whose `analysisRevision` matches the Finding's current revision are included.

## Update review or resolution

Send **one** of `reviewStatus` or `resolutionStatus` per PATCH — both in one call returns
`400 INVALID_REQUEST`.

```json
{ "reviewStatus": "confirmed" }
```

```json
{ "reviewStatus": "dismissed", "dismissalReason": "false_positive" }
```

| Field              | Rules                                                                           |
| ------------------ | ------------------------------------------------------------------------------- |
| `reviewStatus`     | `unreviewed` · `confirmed` · `dismissed`; dismissing requires `dismissalReason` |
| `dismissalReason`  | `false_positive` · `duplicate` · `accepted_risk` · `not_actionable` · `other`   |
| `resolutionStatus` | Manual writes only accept `resolved` or `unresolved`                            |

Dismissal atomically clears resolution state back to `unresolved`. Setting `resolved` also confirms
the Finding and stamps `resolvedAt`. A Finding whose primary work item is `todo`, `doing`, or
`unknown` cannot be dismissed (`409 ACTIVE_WORK_ITEM`) or manually resolved
(`409 WORK_ITEM_NOT_DONE`). The PATCH response is the enriched detail view.

## Handoffs and work items

Start a handoff with `{ "provider": "github"|"gitlab"|"linear"|"jira", "destination": {...} }`;
the configured connector default is used when `destination` is omitted. Only one current handoff and
one primary work item exist per Finding.

```bash
curl -X POST "$PROVON_API_URL/projects/$PROJECT_ID/checks/findings/$FINDING_ID/handoffs" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{ "provider": "github", "destination": { "owner": "provon", "repo": "provon" } }'
```

A successful start returns `201` with the enriched detail view; completing a handoff automatically
confirms the Finding.

| Action  | Route                                          | Rules / response                                                                                       |
| ------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Retry   | `POST .../handoffs/:handoffId/retry`           | Current handoff with `status: failed` only                                                             |
| Abandon | `POST .../handoffs/:handoffId/abandon`         | Stops tracking a failed handoff; no external issue to close; detail view returns `handoff: null`       |
| Replace | `POST .../work-items/:workItemId/replacements` | Same `{provider, destination}` body; supersedes the old item and creates the replacement primary (201) |
| Sync    | `POST .../work-items/:workItemId/sync`         | Returns `{ outcome, finding }`                                                                         |

Sync `outcome`: `updated` · `unchanged` · `failed` · `not_syncable` (no external identity yet) ·
`not_current` (no longer primary).

| Object            | Fields / enums                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FindingHandoff`  | Creation record; `status`: `pending` · `failed` · `completed`                                                                                               |
| `FindingWorkItem` | Exists only after the provider returns an external identity; `status`: `todo` · `doing` · `done` · `canceled` · `unknown`; `syncStatus`: `synced` · `error` |

`GET .../work-items` → `{ "workItems": [...] }`; `GET .../work-items/:workItemId` →
`{ "workItem": {...} }`.

## Errors

| HTTP  | Code                                                                               | When                                                                            |
| ----- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `400` | `INVALID_FILTER`                                                                   | Unsupported enum, malformed cursor/search, or `lastSeenAfter >= lastSeenBefore` |
| `400` | `INVALID_REQUEST`                                                                  | Review and resolution in one PATCH, or no supported field                       |
| `400` | `INVALID_REVIEW_STATUS` / `INVALID_DISMISSAL_REASON` / `INVALID_RESOLUTION_STATUS` | Invalid PATCH enum                                                              |
| `400` | `INVALID_WORK_ITEM_PROVIDER` / `INVALID_WORK_ITEM_DESTINATION`                     | Bad handoff provider or destination                                             |
| `404` | `FINDING_NOT_FOUND` / `WORK_ITEM_NOT_FOUND` / `HANDOFF_NOT_FOUND`                  | Missing resource or wrong Finding ownership                                     |
| `409` | `ACTIVE_WORK_ITEM` / `WORK_ITEM_NOT_DONE`                                          | Lifecycle blocked by an open work item                                          |
| `409` | `FINDING_DISMISSED` / `HANDOFF_ALREADY_EXISTS`                                     | Handoff preconditions                                                           |
| `409` | `HANDOFF_NOT_CURRENT` / `HANDOFF_NOT_RETRYABLE` / `HANDOFF_IN_PROGRESS`            | Handoff state/claim conflicts                                                   |
| `409` | `WORK_ITEM_NOT_CURRENT`                                                            | Work item replaced or no longer primary                                         |
| `500` | `HANDOFF_OPERATION_FAILED`                                                         | Unmapped handoff failure                                                        |
| `503` | `HANDOFF_PROVIDER_UNAVAILABLE`                                                     | Connector missing/disabled or default destination unset                         |
| `503` | `FINDING_WORK_ITEMS_UNAVAILABLE`                                                   | Service not mounted in this deployment                                          |

## Related

- [Findings overview](../findings/index.md) · [Checks API](./checks.md) ·
  [repair handoff](../findings/repair-handoff.md)
- [Trace Read API](./traces.md) · [Workspace API · Rules](./workspace.md#unified-rules) · [API overview](./index.md)
