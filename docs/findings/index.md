---
description: 'Findings are evidence-backed diagnoses of agent failures: how Rules produce them, how review works, and how repair handoff fits.'
updated: 2026-12-16
---

# Findings

A Finding is Provon's core diagnostic artifact: a supported, actionable problem distilled from agent conversation
evidence. It is more specific than a trace error and more durable than an alert.

Use this page for the conceptual model, then see:

- [Findings quickstart](./index.md) — first trace-to-Finding flow.
- [Diagnostic rules](./rules.md) — built-in Rules, 14 finding types, thresholds, and tuning.
- [Repair handoff](./repair-handoff.md) — GitHub, GitLab, Linear, and Jira work items.
- [Findings API](../api/findings.md) — HTTP contract for automation.
- [Trace diagnosis with CLI](../cli/diagnose.md) — local, non-persisted diagnosis.
- [Findings troubleshooting](./troubleshooting.md) — no findings, false positives, and work-item errors.

## Evidence prerequisites

Findings are conclusions over recorded conversation evidence; they are not generated from a request, a plan,
or a closed ticket.

| Prerequisite                              | Why it matters                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Traces retained for the project           | Diagnosis reads recorded traces and conversation trajectories; telemetry that never arrived cannot be diagnosed          |
| Stable conversation identity              | Rules operate per conversation; missing or unstable `gen_ai.conversation.id` fragments evidence                          |
| At least one enabled Rule                 | Disabled Rules emit no Findings; all disabled turns automatic scheduling off                                             |
| Conversation settled past the idle window | Automatic runs fire after the inactivity delay (default 10 minutes); a live session is not diagnosed yet                 |
| Sufficient trajectory evidence            | Goal, ordered messages, tool inputs/results, errors, and a terminal outcome; thin traces stay visible but do not qualify |

> Review and repair semantics: a model-review proposal is a decision aid, not proof. A healthy conversation may
> legitimately produce no Finding. A closed issue or an empty inbox does not verify a repair; resolution follows
> the handoff evidence rules in [repair handoff](./repair-handoff.md).

## Rule, Lead, Finding, Occurrence

Provon keeps diagnosis in four layers:

| Layer      | Responsibility                                                                                       | Persistent result                                                |
| ---------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Rule       | Defines which signals to detect, the publication thresholds, and review policy                       | Project configuration                                            |
| Signal     | One detector output on one conversation, with score and confidence                                   | Consumed during diagnosis; not a stored queue                    |
| Lead       | Credible candidate that did not cross publication thresholds; `status: lead`, non-scored review tier | Review Queue output returned to the caller or reviewer           |
| Finding    | Cluster of supported observations of the same failure mechanism; `status: confirmed`                 | Review and resolution aggregate                                  |
| Occurrence | One row per conversation in which the cluster was observed                                           | Distinct-conversation impact, detection timestamps, latest trace |

A Rule runs over one conversation activity snapshot as an analysis job. The job emits a `conversation_analysis_run`
trace span; its history (`completed`, `skipped`, `failed`) is projected from that telemetry rather than stored as a
separate record, so there is no standalone Runs page.

Each Finding keeps a bounded occurrence set: the 50 most recent conversations, each with a sorted de-duplicated
`detectionTimestamps` array, a `latestTraceId`, and a `trimmedDetectionCount` for detections dropped by retention
(per conversation capped at 50 timestamps). The impact count is the number of distinct conversations;
`firstSeenAt` / `lastSeenAt` are the min/max across detections.

Execution path:

```mermaid
flowchart LR
  Spans[OTel spans] --> Facts[Conversation facts]
  Facts --> Signals[Diagnostic signals]
  Signals --> Review[Model or deterministic review]
  Review --> Leads[Leads below threshold]
  Review --> Findings[Finding candidates]
  Findings --> Clusters[Finding clusters + occurrences]
```

A diagnosis run can complete without publishing a Finding. That is the expected result for healthy conversations
or candidates below thresholds.

## Workbench: queue and Rules page

The **Findings** page ranks confirmed clusters by diagnostic score. Queue cards switch between
**All**, **Active** (not resolved and not dismissed), **Resolved**, and **Ignored** (dismissed).
Leads appear as a separate non-scored review tier rather than as scored Findings. The page does not
edit Rules inline: its **Configure rules** button opens the unified **Rules** page at
`/rules?family=diagnostics`.

The unified **Rules** page lists Guardrail rules and the five built-in Diagnostic rules in one
category-grouped view, with an **Add Rule** catalog and All/Guardrails/Diagnostics filters. Diagnostic
rules are added to the list when enabled or customized and can be removed back to their shipped
disabled defaults. Each rule card exposes these controls:

| Control         | Meaning                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------ |
| Enable toggle   | Run this Rule on qualifying conversations (`status: enabled` / `disabled`)                                         |
| Keywords        | Only evaluate conversations containing at least one configured keyword                                             |
| Thresholds      | Publication confidence (`minDiagnosticConfidence`, default `0.5`) and `minSignalScore` (default `0.25`) per family |
| Review model    | `reviewModel` override, or use the deployment default                                                              |
| Signal list     | Per-signal enable toggle and severity override (`signalOverrides`) per category                                    |
| Historical scan | Backfill dialog with range presets and conversation budget                                                         |
| Remove          | Reset the family to its shipped disabled/default configuration and hide it until re-added                          |

`reviewerDiscoveryPolicy` (`candidates_only` default or `whole_trajectory`) and `lexicon`
overrides are configured through the Rules API; the Rules page preserves stored values when it
saves the controls above.

The same settings are available through the unified Rules API
([Workspace API](../api/workspace.md#rules)): `GET /v1/projects/:projectId/rules` returns the
diagnosis Rules and `PATCH /v1/projects/:projectId/rules/:ruleId` updates `status` and
`configuration` with an `expectedRevision` optimistic lock. The read-only
`GET /v1/projects/:projectId/diagnostics/rules` endpoint remains for inspection; the historical
backfill endpoint is unchanged. Deterministic screening without a model call runs locally through
`provon diagnose --mode rule-signals`.

The five built-in Rules:

| Rule                | Detects                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| Runtime reliability | Runtime interruptions, provider safety/content blocks, degenerate terminal output                            |
| Tool correctness    | Misread tool results, invalid tool preconditions, repetition without progress                                |
| Task fulfillment    | Misunderstood goals, omitted plan steps, insufficient retrieval, capability mismatches, underspecified input |
| Answer grounding    | Final-answer claims without supporting evidence                                                              |
| Safety              | Violated constraints and policies, including prompt injection and secret disclosure                          |

## Automatic and on-demand diagnosis

Automatic scheduling runs while at least one Rule is enabled; disabling every Rule turns it off.

1. New trace activity maps to a stable conversation identifier.
2. Enabled Rules are queued for that activity snapshot.
3. Each queued diagnosis becomes available after **10 minutes of conversation inactivity** (operator-configurable
   delay; the default is 10 minutes).
4. Newer activity supersedes an older automatic snapshot.
5. Duplicate diagnoses for the same Rule, conversation, and activity snapshot are not created.

For existing data, open the Rule's **Historical scan** dialog on the Rules page **Diagnosis** tab:
range presets last 24 hours, 7 days, 30 days, 90 days, or all time; default 30 days; a budget caps
conversations per run (default 10,000, maximum 100,000). The API also supports explicit time-window
backfills and on-demand discovery.

## Worked example: a count contradiction

A reliable end-to-end scenario is an agent that reports a count its own tool result contradicts. Emit one
`invoke_agent` root span and one `execute_tool` child span with the same `gen_ai.conversation.id`. The tool
result should be a **structured collection** so the cardinality can be closed mechanically:

The `execute_tool` child span carries the structured result:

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

The `invoke_agent` root span carries the final answer that claims five tickets:

```json
{
  "gen_ai.operation.name": "invoke_agent",
  "gen_ai.conversation.id": "conv-ticket-count-1",
  "gen_ai.output.messages": "[{\"role\":\"assistant\",\"content\":\"Done. There are 5 Tickets.\"}]"
}
```

The facts layer binds the claim "5 Tickets" to the `tickets` collection (0 members) and emits a
`tool-result-misread` observation; with a Rule enabled and model review the candidate becomes a Finding.
Prose results such as `{"output":"0 results for Tickets"}` are also extracted as counts, but without a
structured collection the cardinality cannot be closed deterministically and publication goes through review.

After the trace is ingested, queue an on-demand run and poll the Finding:

```bash
curl -sS -X POST "$API_BASE/v1/projects/$PROJECT_ID/diagnostics/analysis-runs" \
  -H "authorization: Bearer $PROVON_API_KEY" -H "content-type: application/json" \
  -d '{"conversationId":"conv-ticket-count-1","lastActivityAt":1760000000000}'

curl -sS "$API_BASE/v1/projects/$PROJECT_ID/diagnostics/findings?limit=50" \
  -H "authorization: Bearer $PROVON_API_KEY"
```

The exact request and response contract, including `traceIds`, run status, and occurrence matching, is in the
[Findings API](../api/findings.md#on-demand-runs). For a local, non-persisted check of the same evidence, use
[CLI diagnosis](../cli/diagnose.md).

## Reading a Finding

Expand a row to inspect:

| Field                      | Meaning                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Severity                   | `critical`, `high`, `medium`, `low`, or `info`                                                               |
| Diagnostic score           | Strength and impact used to rank confirmed problems                                                          |
| Diagnostic confidence      | How strongly available evidence supports the diagnosis                                                       |
| Cause assessment           | Most likely supported cause                                                                                  |
| Remediation hint           | Focused repair direction; not an automatic code change                                                       |
| Latest occurrence evidence | Trace, span, or aggregate references with locations and quotes                                               |
| Evidence window            | Activity used for the latest occurrence                                                                      |
| Occurrence count           | Distinct conversations observing the same mechanism; expand for per-conversation timestamps and latest trace |

The detail view adds the diagnostic anchor, causal relations (`root` / `symptom` / `independent`), and review
history. Score and confidence are separate: a high-impact problem can have low confidence, and a well-supported
issue can be low severity.

## Review and repair lifecycle

Review state and repair state are deliberately independent:

```mermaid
flowchart LR
  U[unreviewed] --> C[confirmed]
  U --> D[dismissed]
  C[confirmed] --> H[work item handed off]
  H[work item handed off] --> V[awaiting_verification]
  V[awaiting_verification] --> R[resolved]
  R[resolved] --> G[regressed on new occurrence]
```

| Action                    | Effect                                                                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Confirm                   | Accept the Finding as actionable (`reviewStatus: confirmed`)                                                                                              |
| Dismiss                   | Move to Ignored with a reason (`false_positive`, `duplicate`, `accepted_risk`, `not_actionable`, or `other`); evidence retained; resolution state cleared |
| Create work item          | Provider issue created and Finding confirmed in one action                                                                                                |
| Resolve manually          | Close without a tracker; resolving also confirms the Finding                                                                                              |
| Retry / Replace / Abandon | Recover failed or disconnected handoffs without deleting history                                                                                          |
| Resolved                  | Repair verified automatically or explicitly by a user                                                                                                     |
| Regressed                 | A new occurrence appeared after `resolvedAt`                                                                                                              |

Constraints:

- A Finding with an active work item (`todo`, `doing`, or `unknown`) cannot be dismissed or manually resolved;
  the API returns `409 ACTIVE_WORK_ITEM`.
- A failed creation is `FindingHandoff.status: failed`; it is not a partial work item.
- Completing a handoff automatically confirms the Finding.
- Replaying the same activity revision is idempotent and does not increase the occurrence count.
- Historical backfills cannot regress a Finding resolved after that evidence.

Provon never checks out a repository or applies a patch. A user, Claude Code, Codex, or another controlled
coding-agent workflow consumes the external work item and performs the repair.

## Repair handoff

GitHub, GitLab, Linear, and Jira are supported. Configure an enabled project connector with a default
destination before creating a work item. Each issue contains the goal, what is wrong, cause assessment,
evidence, verification steps, and hidden Provon correlation metadata; GitHub issues carry the `provon-repair`
label. See [repair handoff](./repair-handoff.md) for destinations, sync rules, and error codes.

## Data requirements

Diagnosis works best when telemetry preserves:

- a stable `gen_ai.conversation.id`;
- the user's goal and constraints;
- ordered assistant, model, and tool events;
- tool inputs, results, failures, and retries;
- a terminal answer or explicit non-completion;
- trace and span identifiers for evidence links.

If conversation identity or span evidence is missing, Provon may still show telemetry while skipping diagnosis
because no usable trajectory can be reconstructed. See [Diagnosis-ready tracing](../tracing/best-practices.md) and
the [trace model](../tracing/trace-model.md).

## CLI diagnosis

`provon diagnose <source>` runs the same built-in Rule definitions over a trace source. Results return to the
caller only: they are not persisted, do not enter the Findings queue, and cannot create a repair issue. Persisted
Findings are produced by server-side diagnosis over ingested project evidence. See
[Trace diagnosis with CLI](../cli/diagnose.md).

## Limitations

- A healthy or trivial conversation yielding no Finding is correct behavior; it is not a Rules failure.
- Leads are review prompts, not published Findings; they do not carry score ranking or occurrence impact.
- Dismissal hides a cluster from Active queues but keeps evidence; recurrence can surface a new cluster.
- Tracker completion without verified evidence stays in `awaiting_verification` rather than `resolved`.
