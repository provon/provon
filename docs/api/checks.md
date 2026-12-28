---
description: REST reference for Checks rules, dry-run previews, historical scans, and submitting and reading analysis runs.
updated: 2026-12-28
---

# Checks API

Use this API to inspect check rules, preview a rule, or run Checks on recorded conversations.
Paths below are relative to `/v1/projects/:projectId/checks`. There is no public key-only
route without a project ID.

| Caller            | Read routes    | Mutations        |
| ----------------- | -------------- | ---------------- |
| Project API key   | `checks:read`  | `checks:write`   |
| Signed-in session | `project:read` | `project:update` |

The [unified Rules API](./workspace.md#unified-rules) handles enablement and configuration with
`rules:read` and `rules:write`. Use the [Findings API](./findings.md) to work with published
issues and repair handoffs.

## Route map

| Method | Path                               | Purpose                                  |
| ------ | ---------------------------------- | ---------------------------------------- |
| `GET`  | `/rules`                           | List built-in rules and configuration    |
| `GET`  | `/rules/:ruleId`                   | Read one rule                            |
| `POST` | `/rules/:ruleId/backfill-requests` | Queue a scan over a time window          |
| `POST` | `/rules/:ruleId/dry-run`           | Preview a rule on sample messages        |
| `POST` | `/findings/discover`               | Check the latest conversation snapshot   |
| `POST` | `/analysis-runs`                   | Queue a run for a specified conversation |
| `GET`  | `/analysis-runs/:conversationId`   | Read the run for a submitted revision    |

## Rules and configuration

Automatic scheduling is active while at least one check rule is enabled. Update a rule with
`PATCH /v1/projects/:projectId/rules/:ruleId` and `{ status?, configuration?, expectedRevision? }`.
See [Check rules](../checks/rules.md#configuration) for fields, reviewer policies, and defaults,
and the [Workspace API](./workspace.md#unified-rules) for revision conflicts.

### Backfill

Send `POST /rules/:ruleId/backfill-requests` with a body such as:

```json
{ "startMs": 1760000000000, "endMs": 1760086400000, "maxConversations": 100 }
```

Both timestamps are required non-negative epoch milliseconds with `startMs < endMs`.
`maxConversations` is an integer from `1` to `100000` (default `10000`). Queued requests return
`202`; send an `Idempotency-Key` header to avoid duplicate backfills for the same rule and window.

### Dry-run preview

`POST /rules/:ruleId/dry-run` runs only the deterministic detector on a sample, without model
review, persistence, or backfill. It requires read access.

```json
{
  "messages": [
    { "role": "user", "content": "..." },
    { "role": "assistant", "content": "..." }
  ]
}
```

Send a non-empty array of at most 60 messages and 20,000 total characters. Roles are `user`,
`assistant`, `tool`, and `system`. Response:

```json
{
  "ruleId": "rule_...",
  "categoryKeys": ["..."],
  "deterministic": true,
  "totals": { "published": 0, "withheld": 0, "cues": 0 },
  "observations": [
    {
      "categoryKey": "...",
      "findingType": "...",
      "status": "published",
      "gateReason": null,
      "severity": "high",
      "title": "...",
      "detail": "..."
    }
  ]
}
```

## On-demand runs

`POST /analysis-runs` queues a check of a specified conversation:

```json
{ "conversationId": "conv_123", "lastActivityAt": 1760000000000, "traceIds": ["trace_123"] }
```

`conversationId` and `lastActivityAt` are required. `traceIds` is optional and filtered to
strings. The response is `202`, for example `{ "enabledRules": 1, "runsCreated": 1 }`.

### Discover the latest snapshot

`POST /findings/discover` selects the latest conversation snapshot and queues work. It does not
run the model reviewer inline. The response is `202`:

```json
{
  "conversationId": "conv_123",
  "runId": "checkrulejob...",
  "revision": "checkrevision...",
  "enabledRules": 1,
  "runsCreated": 1
}
```

With no enabled rule, `runId` and `revision` are `null` and `runsCreated` is `0`. A manual
submission advances a pending automatic run with the same revision to run immediately.
Automatic, manual, and backfill runs share the same queue.

### Read a run

Read the exact submitted revision with
`GET /analysis-runs/:conversationId?revision=<returned-revision>`. The response contains
`runId`, `conversationId`, `revision`, `status`, `outcome`, `findings`, `checks`, and `error`.

| Field     | Values                                                                        |
| --------- | ----------------------------------------------------------------------------- |
| `status`  | `pending` · `in_progress` · `completed` · `skipped` · `failed` · `superseded` |
| `outcome` | `null` until completed, then `findings_found` or `no_findings`                |
| `checks`  | Publication audit attributes projected from run telemetry                     |

The coordinator is authoritative while work is pending, running, or retrying. Completed
outcomes come from trace telemetry; Basin SQL read visibility can lag the write, so a cleared
coordinator does not imply zero Findings. Finding references come from the completed run, while
Finding details reflect the current issue record. Leaving the Workbench wait screen cancels the
wait, not the check. The CLI uses `provon findings discover` and
`provon findings run <conversation-id> --revision <revision>`.

## Errors

| HTTP  | Code                               | When                                                  |
| ----- | ---------------------------------- | ----------------------------------------------------- |
| `400` | `INVALID_CHECK_RULE`               | Rule configuration is invalid.                        |
| `400` | `INVALID_CHECK_RUN`                | `conversationId` or `lastActivityAt` is missing.      |
| `400` | `INVALID_BACKFILL_WINDOW`          | The window or conversation budget is invalid.         |
| `400` | `INVALID_RULE_DRY_RUN`             | Messages are missing or exceed the limits.            |
| `402` | `CHECK_INSUFFICIENT_CREDITS`       | Balance is insufficient for a model-reviewed run.     |
| `404` | `CHECK_RULE_NOT_FOUND`             | The rule ID is unknown.                               |
| `404` | `DISCOVERY_CONVERSATION_NOT_FOUND` | The project has no recent conversation for discovery. |
| `409` | `DISCOVERY_CONVERSATION_NOT_READY` | The latest conversation is not ready.                 |
| `500` | `DISCOVERY_FAILED`                 | An unmapped discovery failure occurred.               |
| `503` | `CHECK_RULES_UNAVAILABLE`          | The rule service is unavailable in this deployment.   |

## Related

[Checks](../checks/index.md) · [Checks troubleshooting](../checks/troubleshooting.md) ·
[Findings API](./findings.md) · [Trace Read API](./traces.md)
