---
description: Review evidence-backed Findings, see where a problem recurs, and track its repair and resolution.
updated: 2026-12-19
---

# Findings

A Finding is a supported, actionable problem surfaced by [Checks](../checks/index.md). It groups
observations of the same problem across conversations, so you can read the evidence once and track
how often the issue occurs.

```mermaid
flowchart LR
  S["Checks"] -->|"supported problem"| C["Finding"] --> O["Occurrences"]
  S -->|"candidate for review"| L["Lead"]
```

> [!NOTE]
> An empty queue does not verify a repair. Use [Checks troubleshooting](../checks/troubleshooting.md)
> to see whether a run completed and had enough evidence to surface a problem.

## When a task needs you

For tasks dispatched in Provon, open **Tasks** to see what is blocking work, the last checkpoint
the runner reported, and the next action. A task can need an answer, lose contact with its runner,
or stop at an action such as a Git push rejected for authentication. A saved local commit or agent
session can help you pick up where work stopped. If no checkpoint was reported, the task says so.

Use **Answer and continue** or **Continue task** after addressing the blocker. Provon passes the
saved session to agents that support resuming, and includes any observed local commit in the next
run's instructions. If the runner went offline during an external write, verify whether that
write took effect before repeating it.

Workbench shows new blockers for tasks you dispatched in the open project. In **Tasks**, choose
**Notify me when tasks get blocked** to allow system notifications while the project is open in a
background tab or desktop window. Notification previews omit task contents. If Provon is closed,
open **Tasks** to see outstanding blockers.

## Findings, leads, and occurrences

| Item       | What it represents                                                |
| ---------- | ----------------------------------------------------------------- |
| Lead       | A credible candidate shown separately from scored Findings.       |
| Finding    | Supported observations of one problem, grouped for review.        |
| Occurrence | One observing conversation, with timestamps and its latest trace. |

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

## Workbench

The **Findings** page ranks confirmed clusters by score; filters are **All / Active / Resolved /
Ignored**. Leads are a separate non-scored tier. Use **Configure rules** to open
[Rules → Checks](../checks/rules.md).

## Reading a Finding

| Field                               | Meaning                                                             |
| ----------------------------------- | ------------------------------------------------------------------- |
| Severity                            | `critical`/`high`/`medium`/`low`/`info`.                            |
| Check score / confidence            | Ranking strength/impact vs evidence support — independent axes.     |
| Cause assessment / remediation hint | Supported cause; focused repair direction, not an automatic change. |
| Latest occurrence evidence          | Trace/span references with locations and quotes; evidence window.   |
| Occurrence count                    | Distinct conversations; expand for timestamps and latest trace.     |

Detail adds the check anchor, causal relations (`root`/`symptom`/`independent`), and review
history.

## Repair handoff

GitHub/GitLab/Linear/Jira with a configured default connector; issues carry goal, wrong behavior,
cause, evidence, verification, hidden correlation metadata; GitHub gets `provon-repair`. Details:
[repair handoff](./repair-handoff.md).

## Troubleshooting

| Symptom                    | Go to                                                                         |
| -------------------------- | ----------------------------------------------------------------------------- |
| No Findings                | [Check whether analysis ran](../checks/troubleshooting.md#no-findings-appear) |
| Too many false positives   | [Tune check rules](../checks/rules.md#how-to-tune)                            |
| Handoff errors             | [Error codes](./repair-handoff.md#handoff-error-responses)                    |
| Resolved Finding reappears | [Regression](./troubleshooting.md#regression)                                 |

## Next

<CardGrid columns="3">
  <Card title="Checks" icon="stethoscope" href="../checks/index.md" desc="Configure rules and run them on recorded evidence."/>
  <Card title="Repair handoff" icon="route" href="./repair-handoff.md" desc="Tracker issues and resolution sync."/>
  <Card title="Findings API" icon="book-marked" href="../api/findings.md" desc="Findings, review, resolution, and handoffs."/>
</CardGrid>
