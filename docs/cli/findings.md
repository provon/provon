---
description: List, inspect, review, and hand off diagnostic Findings with provon findings — work items, diagnostic runs, and rule administration.
updated: 2026-12-19
---

# Findings

`provon findings` works with **persisted** Findings: filter and inspect evidence, record review
decisions, create external work items, query diagnostic runs, and manage diagnostic Rules. For
offline analysis of a local file, use [`provon diagnose`](./diagnose.md).

```mermaid
stateDiagram-v2
  [*] --> Discovered: discover / analyze
  Discovered --> Queried: run --revision
  Queried --> Unreviewed: clustered Finding
  Unreviewed --> Confirmed: update --review-status confirmed
  Unreviewed --> Dismissed: update --review-status dismissed + reason
  Confirmed --> Resolved: update --resolution-status resolved
  Confirmed --> HandedOff: handoff --provider
  HandedOff --> Synced: work-items sync
  HandedOff --> Retried: handoffs retry
```

Read commands need `diagnostics:read`; review, handoff, runs, and backfills need
`diagnostics:write`; Rule writes need `rules:write`.

## List and inspect

```bash
provon findings list --review-status unreviewed --min-score 0.7 --limit 50
provon findings get <finding-id>
```

| Flag                                                 | Values / default                                |
| ---------------------------------------------------- | ----------------------------------------------- |
| `--review-status`                                    | `unreviewed`, `confirmed`, `dismissed`          |
| `--resolution-status`                                | `resolved`, `unresolved` (CLI-accepted)         |
| `--severity <list>`                                  | Comma-separated `critical,high,medium,low,info` |
| `--stage <list>`                                     | Comma-separated stage filter                    |
| `--tracker <list>`                                   | Comma-separated tracker filter                  |
| `--queue <queue>`                                    | `active`, `resolved`, `ignored`                 |
| `--search <text>`                                    | Title, summary, evidence text                   |
| `--min-score` / `--min-confidence`                   | `0` to `1`                                      |
| `--last-seen-after <ms>` / `--last-seen-before <ms>` | Unix milliseconds; before is exclusive          |
| `--cursor <cursor>`                                  | Page cursor                                     |
| `--limit <n>`                                        | `1`–`500`                                       |

`get` returns the Finding with evidence references, occurrences, causal relations, review
history, and the linked work item when present. Page with `pagination.nextCursor`.

## Review a Finding

```bash
provon findings update <finding-id> --review-status confirmed
provon findings update <finding-id> --resolution-status resolved
provon findings update <finding-id> --review-status dismissed \
  --dismissal-reason false_positive
```

| Field                 | Values                                                                    |
| --------------------- | ------------------------------------------------------------------------- |
| `--review-status`     | `unreviewed`, `confirmed`, `dismissed`                                    |
| `--resolution-status` | `resolved`, `unresolved`                                                  |
| `--dismissal-reason`  | `false_positive`, `duplicate`, `accepted_risk`, `not_actionable`, `other` |

Validation rules enforced by the CLI:

- Review and resolution status must be separate calls (`findings.conflicting_update`).
- Dismiss requires `--dismissal-reason` (`findings.dismissal_reason_required`).
- `--dismissal-reason` is valid only with `--review-status dismissed`.
- At least one update field is required (`findings.empty_update`).

## Hand off to a tracker

```bash
provon findings handoff <finding-id> \
  --provider github \
  --destination owner=provon --destination repo=provon
```

`--provider` is required: `github`, `gitlab`, `linear`, or `jira`. Repeat
`--destination key=value` for provider fields (invalid pairs fail as `expected key=value`).
Connectors must be configured first — see [Connectors](./connectors.md).

Work-item lifecycle:

```bash
provon findings work-items list <finding-id>
provon findings work-items get <finding-id> <work-item-id>
provon findings work-items sync <finding-id> <work-item-id>
provon findings work-items replace <finding-id> <work-item-id> --provider linear --destination team=ENG
provon findings handoffs retry <finding-id> <handoff-id>
provon findings handoffs abandon <finding-id> <handoff-id>
```

## Diagnostic runs

```bash
provon findings discover                                   # latest conversation
provon findings analyze <conversation-id>                   # enqueue analysis
provon findings analyze <conversation-id> --last-activity-at 1755216000000 --trace-id <id>
provon findings run <conversation-id> --revision <revision>
```

`discover` and `analyze` enqueue work and return a `revision`; `run` fetches that revision.
`--last-activity-at` defaults to now (milliseconds).

## Diagnostic Rules

```bash
provon findings rules list
provon findings rules get <rule-id>
provon findings rules enable <rule-id>
provon findings rules disable <rule-id>
provon findings rules configure <rule-id> '{"minDiagnosticConfidence":0.6}'
provon findings rules backfill <rule-id> \
  --start 1755216000000 --end 1755302400000 --max-conversations 1000
```

| Subcommand              | Notes                                                                          |
| ----------------------- | ------------------------------------------------------------------------------ |
| `list` / `get`          | Read rule configuration                                                        |
| `enable` / `disable`    | Set `status` to `enabled` / `disabled`                                         |
| `configure <id> <json>` | JSON **object** merged server-side; invalid JSON fails `findings.invalid_json` |
| `backfill <id>`         | Required `--start` and `--end` (ms); optional `--max-conversations`            |

The graphical Rules surface is **Rules → Diagnostics**; see the [Findings guide](../findings/index.md).

## Troubleshooting

| Symptom / code                         | Cause                                  | Fix                                             |
| -------------------------------------- | -------------------------------------- | ----------------------------------------------- |
| `403` on update/handoff/backfill       | Missing `diagnostics:write`            | Use a write-capable key or browser session      |
| `findings.conflicting_update`          | Both status flags in one call          | Split into two updates                          |
| `findings.dismissal_reason_required`   | Dismiss without reason                 | Add `--dismissal-reason`                        |
| `findings.unexpected_dismissal_reason` | Reason without dismissed status        | Use together with `--review-status dismissed`   |
| Handoff stays `failed`                 | Missing connector or wrong destination | Fix the connector, then `handoffs retry`        |
| `run` revision rejected                | Stale revision                         | Re-run `analyze` and use the new revision       |
| No new Findings                        | Rules disabled or thresholds too high  | `rules list`; enable a rule or lower thresholds |
| Backfill returns immediately           | Window has no captured telemetry       | Widen `--start`/`--end`                         |

## Next

<CardGrid columns="3">
  <Card title="Diagnose locally" icon="stethoscope" href="./diagnose.md" desc="Run the same rules over a local trace bundle."/>
  <Card title="Connectors" icon="plug" href="./connectors.md" desc="Configure tracker connections for handoff."/>
  <Card title="Findings guide" icon="book-open" href="../findings/index.md" desc="Clustering, review, and repair workflow."/>
</CardGrid>
