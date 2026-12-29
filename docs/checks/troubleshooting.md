---
description: Diagnose skipped or failed check runs, missing Findings, insufficient evidence, and noisy rules.
updated: 2026-12-28
---

# Checks troubleshooting

A clean conversation, a disabled rule, and a failed reviewer can all leave the Findings
queue empty. Check whether analysis ran and what it evaluated before drawing a conclusion from
the queue.

## No Findings appear

1. **Rules:** Enable a relevant rule in **Settings → Rules → Checks**. `keywords`, if set, must match the
   captured text.
2. **Evidence:** Confirm that the trace is persisted, carries a stable conversation ID, and
   includes the goal, ordered events, tool results, and outcome. Use the
   [check-ready tracing guide](../tracing/best-practices.md) to check the evidence.
3. **Timing:** Wait for the idle window (10 minutes by default), or use **Historical scan** for
   earlier conversations. New activity can supersede a queued snapshot.
4. **Reviewer:** Check **Settings → Models** for a working Auto Router or the rule’s pinned review
   model.
5. **Thresholds:** Inspect the [publication funnel](./rules.md#publication-funnel) for
   candidates held by the evidence, signal, or confidence thresholds. A healthy conversation
   may produce no candidates.

To test detection separately from scheduling and review, run
`provon check <source> --mode rule-signals`. It reports
[deterministically verifiable candidates](./rules.md#what-the-no-model-sweep-recalls) locally
and does not create server Findings.

## Too many false positives

Use [rule tuning](./rules.md#how-to-tune) to raise `minCheckConfidence`, narrow `keywords`, or
disable a noisy signal with `signalOverrides`. Review the cited evidence before changing a
threshold that affects every candidate.

## Rule run statuses

| Status                     | What it means                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `pending` / `in_progress`  | The snapshot is queued or being evaluated.                                                  |
| `superseded`               | Newer activity replaced this snapshot.                                                      |
| `skipped`                  | No enabled rule matched, or the conversation was unavailable or could not be reconstructed. |
| `failed`                   | For example, the reviewer was unavailable, errored, or returned no clear verdict.           |
| `completed`, zero Findings | Rules ran; either no problem was found or no candidate met the publication criteria.        |

Read the [outcome for the submitted revision](../api/checks.md#read-a-run). For tracker and
resolution issues, use [Findings troubleshooting](../findings/troubleshooting.md).
