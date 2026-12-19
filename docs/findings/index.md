---
description: Findings are evidence-backed diagnoses of agent failures — how traces become signals, leads, and clustered Findings, how review and repair states work, and how to hand off fixes.
updated: 2026-12-19
---

# Findings

A Finding is Provon's core diagnostic artifact: a supported, actionable problem distilled from
conversation evidence — more specific than a trace error, more durable than an alert.

```mermaid
flowchart LR
  S["Settled traces"] --> F["Facts"] --> G["Signals"]
  G --> R{"Thresholds + review"}
  R -->|"below gate"| L["Lead"]
  R -->|"published"| C["Finding cluster"] --> O["Occurrences"]
```

## Evidence prerequisites

Findings are conclusions over recorded evidence — never from a request, plan, or closed ticket.

| Prerequisite                    | Why                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Retained traces                 | Diagnosis reads recorded trajectories; missing telemetry cannot be diagnosed.                           |
| Stable `gen_ai.conversation.id` | Rules run per conversation; unstable identity fragments evidence.                                       |
| ≥1 enabled Rule                 | Disabled Rules emit nothing; all disabled stops scheduling.                                             |
| Settled past idle window        | Automatic runs fire after inactivity (default 10 minutes); live sessions wait.                          |
| Enough trajectory               | Goal, ordered messages, tool I/O, errors, terminal outcome; thin traces stay visible but don't qualify. |

> [!NOTE]
> A model-review proposal is a decision aid, not proof. Healthy conversations may produce no
> Finding; a closed issue or empty inbox does not verify a repair.

## Rule, Signal, Lead, Finding, Occurrence

| Layer      | Responsibility                                                   | Result                           |
| ---------- | ---------------------------------------------------------------- | -------------------------------- |
| Rule       | Signals, thresholds, review policy                               | Project config                   |
| Signal     | One detector output per conversation with score/confidence       | Consumed in-run, not queued      |
| Lead       | Credible candidate below thresholds (`status: lead`)             | Non-scored Review Queue tier     |
| Finding    | Cluster of supported observations of one mechanism (`confirmed`) | Review/resolve aggregate         |
| Occurrence | One row per observing conversation                               | Impact, timestamps, latest trace |

A Rule runs over one activity snapshot as an analysis job emitting a `conversation_analysis_run`
span; run history (`completed`/`skipped`/`failed`) is projected from telemetry — no Runs store.
Each Finding keeps the 50 most recent conversations, each with sorted de-duplicated
`detectionTimestamps` (capped at 50), a `latestTraceId`, and `trimmedDetectionCount`. Impact =
distinct conversations; `firstSeenAt`/`lastSeenAt` are min/max across detections.

## Lifecycle

Review and repair state are independent.

```mermaid
stateDiagram-v2
  [*] --> unreviewed
  unreviewed --> confirmed: Confirm
  unreviewed --> dismissed: Dismiss + reason
  confirmed --> handed_off: Create work item
  handed_off --> awaiting_verification: External done
  awaiting_verification --> resolved: Verify
  resolved --> regressed: New occurrence after resolvedAt
  regressed --> awaiting_verification
```

| Action                    | Effect                                                                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Confirm                   | Accept actionable (`reviewStatus: confirmed`).                                                                                    |
| Dismiss                   | Ignored with reason `false_positive`/`duplicate`/`accepted_risk`/`not_actionable`/`other`; evidence retained, resolution cleared. |
| Create work item          | Provider issue created and Finding confirmed in one action.                                                                       |
| Resolve manually          | Close without tracker; also confirms.                                                                                             |
| Retry / Replace / Abandon | Recover failed/disconnected handoffs without deleting history.                                                                    |
| Regressed                 | New occurrence after `resolvedAt`.                                                                                                |

- Active work item (`todo`/`doing`/`unknown`) blocks dismissal and manual resolve → `409 ACTIVE_WORK_ITEM`.
- Failed creation is `FindingHandoff.status: failed`, not a partial item; completing a handoff auto-confirms.
- Replaying the same activity revision is idempotent and does not raise occurrence count.
- Historical backfills cannot regress a Finding resolved after that evidence.

Provon never checks out a repo or patches code; a human or controlled coding-agent workflow performs
the repair.

## Workbench and Rules

The **Findings** page ranks confirmed clusters by score; filters are **All / Active / Resolved /
Ignored**. Leads are a separate non-scored tier. **Configure rules** opens `/rules?family=diagnostics`.
The unified **Rules** page groups all three families — Guardrails (enforcement), Diagnostics (five
rules), Memory (five extraction rules; see [Memory rules](../memory/rules.md)). Diagnostic rules
are added on enable/customize and removable back to shipped disabled defaults.

| Card control    | Meaning                                                                       |
| --------------- | ----------------------------------------------------------------------------- |
| Enable          | Run on qualifying conversations.                                              |
| Keywords        | Only conversations matching a keyword.                                        |
| Thresholds      | `minDiagnosticConfidence` (default `0.5`), `minSignalScore` (default `0.25`). |
| Review model    | `reviewModel` override or deployment default.                                 |
| Signal list     | Per-signal enable and severity override (`signalOverrides`).                  |
| Historical scan | Backfill presets + conversation budget.                                       |
| Remove          | Reset to shipped disabled defaults and hide until re-added.                   |

`reviewerDiscoveryPolicy` (`candidates_only` default / `whole_trajectory`) and `lexicon` are API
configured; the page preserves stored values. Automation: unified Rules API
([Workspace API](../api/workspace.md#unified-rules)) `GET /v1/projects/:projectId/rules` (all families),
`PATCH .../rules/:ruleId` with `expectedRevision`; read-only `GET .../diagnostics/rules` remains.
No-model screening runs locally: `provon diagnose --mode rule-signals`.

## Five built-in rules

| Rule                | Key                   | Detects                                                                                               |
| ------------------- | --------------------- | ----------------------------------------------------------------------------------------------------- |
| Runtime reliability | `runtime-reliability` | Interruptions, provider safety/content blocks, degenerate output                                      |
| Tool correctness    | `tool-correctness`    | Misread results, invalid preconditions, repetition without progress                                   |
| Task fulfillment    | `task-fulfillment`    | Misunderstood goals, omitted steps, insufficient retrieval, capability mismatch, underspecified input |
| Answer grounding    | `answer-grounding`    | Final claims without evidence                                                                         |
| Safety              | `safety`              | Constraint/policy violations incl. injection and secret disclosure                                    |

The 14-type taxonomy, thresholds, funnel, and tuning: [Diagnostic rules](./rules.md).

## Automatic and on-demand runs

<Steps>
  <Step title="Queue">
    New activity maps to a stable conversation id; enabled Rules queue for the snapshot; newer
    activity supersedes older snapshots; duplicates are not created.
  </Step>
  <Step title="Settle">
    Runs become available after **10 minutes of inactivity** (operator-configurable default).
  </Step>
  <Step title="Backfill">
    **Historical scan** presets 24h/7d/30d/90d/all, default 30d; budget default 10,000
    conversations, max 100,000. API supports explicit windows and on-demand discovery.
  </Step>
</Steps>

## Worked example: count contradiction

One `invoke_agent` root span plus one `execute_tool` child sharing `gen_ai.conversation.id`; the
tool result is a structured collection so cardinality closes mechanically:

```json
{
  "gen_ai.operation.name": "execute_tool",
  "gen_ai.tool.name": "query_tickets",
  "gen_ai.tool.call.id": "call-1",
  "gen_ai.tool.call.arguments": "{\"query\":\"SELECT COUNT(*) FROM tickets\"}",
  "gen_ai.tool.call.result": "{\"tickets\":[]}",
  "gen_ai.conversation.id": "conv-ticket-count-1"
}
```

```json
{
  "gen_ai.operation.name": "invoke_agent",
  "gen_ai.conversation.id": "conv-ticket-count-1",
  "gen_ai.output.messages": "[{\"role\":\"assistant\",\"content\":\"Done. There are 5 Tickets.\"}]"
}
```

The facts layer binds "5 Tickets" to the `tickets` collection (0 members) and emits
`tool-result-misread`; with review enabled it becomes a Finding. Prose counts
(`{"output":"0 results for Tickets"}`) are extracted but not mechanically closable without a
structured collection, so they go through review.

```bash
curl -sS -X POST "$API_BASE/v1/projects/$PROJECT_ID/diagnostics/analysis-runs" \
  -H "authorization: Bearer $PROVON_API_KEY" -H "content-type: application/json" \
  -d '{"conversationId":"conv-ticket-count-1","lastActivityAt":1760000000000}'

curl -sS "$API_BASE/v1/projects/$PROJECT_ID/diagnostics/findings?limit=50" \
  -H "authorization: Bearer $PROVON_API_KEY"
```

Contract: [Findings API](../api/findings.md#on-demand-runs); local non-persisted check:
[CLI diagnosis](../cli/diagnose.md).

## Reading a Finding

| Field                               | Meaning                                                             |
| ----------------------------------- | ------------------------------------------------------------------- |
| Severity                            | `critical`/`high`/`medium`/`low`/`info`.                            |
| Diagnostic score / confidence       | Ranking strength/impact vs evidence support — independent axes.     |
| Cause assessment / remediation hint | Supported cause; focused repair direction, not an automatic change. |
| Latest occurrence evidence          | Trace/span references with locations and quotes; evidence window.   |
| Occurrence count                    | Distinct conversations; expand for timestamps and latest trace.     |

Detail adds the diagnostic anchor, causal relations (`root`/`symptom`/`independent`), and review
history.

## Handoff, data, CLI

GitHub/GitLab/Linear/Jira with a configured default connector; issues carry goal, wrong behavior,
cause, evidence, verification, hidden correlation metadata; GitHub gets `provon-repair`. Details:
[repair handoff](./repair-handoff.md).

Best telemetry: stable conversation id, goal/constraints, ordered events, tool I/O/failures/retries,
terminal answer or explicit non-completion, trace/span ids — see
[diagnosis-ready tracing](../tracing/best-practices.md) and [trace model](../tracing/trace-model.md).
`provon diagnose <source>` runs the same rules locally: caller-only results, not persisted, no
queue/issue — [CLI diagnosis](../cli/diagnose.md).

## Troubleshooting

| Symptom                    | Go to                                                         |
| -------------------------- | ------------------------------------------------------------- |
| No Findings                | [No Findings appear](./troubleshooting.md#no-findings-appear) |
| Too many false positives   | [Tune](./rules.md#how-to-tune)                                |
| Handoff errors             | [Error codes](./repair-handoff.md#handoff-error-responses)    |
| Resolved Finding reappears | [Regression](./troubleshooting.md#regression)                 |

## Next

<CardGrid columns="3">
  <Card title="Diagnostic rules" icon="stethoscope" href="./rules.md" desc="14 types, five rules, thresholds, funnel, tuning."/>
  <Card title="Repair handoff" icon="route" href="./repair-handoff.md" desc="Tracker issues and resolution sync."/>
  <Card title="Findings API" icon="book-marked" href="../api/findings.md" desc="Runs, findings, handoffs contract."/>
</CardGrid>
