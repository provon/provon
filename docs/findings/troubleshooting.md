---
description: Diagnose empty Findings queues, false positives, handoff failures, regressions, and skipped/failed diagnosis runs — with status codes, sync vocabularies, and fixes.
updated: 2026-12-19
---

# Findings troubleshooting

Diagnostics read recorded evidence. Missing trace, disabled Rule, and healthy conversation look
different and need different fixes.

```mermaid
flowchart TD
  Q{"No Findings?"} --> A{"Rule enabled?"}
  A -->|"no"| F1["Enable a Rule"]
  A -->|"yes"| B{"Trace + conversation id?"}
  B -->|"no"| F2["Fix ingestion/identity"]
  B -->|"yes"| C{"Settled + keyword match?"}
  C -->|"no"| F3["Wait / broaden keywords"]
  C -->|"yes"| D{"Above gates?"}
  D -->|"no"| F4["Lower thresholds / check leads"]
  D -->|"yes"| E["Healthy or review failure"]
```

| Symptom                     | Section                                         |
| --------------------------- | ----------------------------------------------- |
| No Findings after traffic   | [No Findings appear](#no-findings-appear)       |
| Too many low-value Findings | [False positives](#too-many-false-positives)    |
| Handoff creation fails      | [Handoff errors](#handoff-and-work-item-errors) |
| Resolved Finding reappears  | [Regression](#regression)                       |
| Run skipped or failed       | [Run statuses](#rule-run-statuses)              |

> [!NOTE]
> An empty queue is not a health signal — no traces, disabled Rules, and clean conversations all
> produce one. A closed tracker item is not resolution until sync rules agree.

## No Findings appear

1. **Rule disabled** — automatic runs need ≥1 enabled Rule. Open **Rules → Diagnostics**
   (`/rules?family=diagnostics`); enabling none stops scheduling.
2. **Trace not diagnosable** — valid OTel can be too thin: stable `gen_ai.conversation.id`, goal,
   ordered model/tool/retrieval/final events, tool I/O/failures/retries, terminal answer or explicit
   non-completion. Check against [diagnosis-ready tracing](../tracing/best-practices.md). Metadata-only
   or redacted traces stay visible but miss evidence floors.
3. **Has not run yet** — automatic queue after **10 minutes inactivity**; use **Historical scan**
   for history (24h/7/30/90 days/all or custom; default 30d; conversation budget).
4. **Keywords** — `keywords` restricts to case-insensitive matches over captured text; remove or
   broaden to test.
5. **Thresholds** — temporarily lower `minSignalScore`/`minDiagnosticConfidence`; a candidate that
   appears was near the boundary — tune back or use a signal override. Below-gate candidates are
   non-scored **leads**.
6. **Healthy conversation** — expected. Review-only types
   (`goal-misunderstood`, `retrieval-insufficient`, `input-underspecified`,
   `capability-unavailable`) never publish in local `rule-signals`; see
   [recall](./rules.md#what-the-no-model-sweep-recalls).
7. **Queued but nothing** — confirm persistence (not just accepted `200`), queue time range, and
   conversation identity (ungrouped traces diagnose one trace); a failed run keeps counters but
   publishes nothing.

## Too many false positives

| Move                            | Details                                                                                              |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Raise `minDiagnosticConfidence` | Fastest low-confidence suppression.                                                                  |
| Disable noisy types             | `signalOverrides` per category `{ "enabled": false }`.                                               |
| Lower severity                  | Set `"severity": "low"`/`"info"` for useful-but-rare categories.                                     |
| Add `keywords`                  | Scope the Rule to relevant conversations.                                                            |
| Deterministic screening         | `provon diagnose --mode rule-signals` for predictable mechanical output; judgment-type recall drops. |

```json
{
  "configuration": {
    "signalOverrides": {
      "repetition-no-progress": { "enabled": false },
      "incoherent-answer": { "enabled": false }
    }
  }
}
```

Production always runs reviewed-diagnosis on `candidates_only`; no server-side no-model switch.

## Handoff and work item errors

| Code / symptom                       | Fix                                                                                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `HANDOFF_PROVIDER_UNAVAILABLE` (503) | Provider enabled/reachable? Default destination set? Token expired/revoked? Retry after recovery.                                    |
| `HANDOFF_ALREADY_EXISTS` (409)       | One current handoff: retry/abandon failed one or **Replace** for an existing primary item.                                           |
| `HANDOFF_NOT_RETRYABLE` (409)        | **Retry** only on `failed` `FindingHandoff`; with a `FindingWorkItem` use **Sync**, else **Replace**.                                |
| `ACTIVE_WORK_ITEM` (409)             | Finish the `todo`/`doing`/`unknown` item, sync, then change review state.                                                            |
| `WORK_ITEM_NOT_DONE` (409)           | Sync to done first; GitHub may auto-resolve per [check rules](./repair-handoff.md#resolution-sync).                                  |
| Sync `failed`/`error`                | Expired/revoked OAuth, deleted issue, changed default destination, provider down/rate-limited → reconnect, **Sync**, or **Replace**. |

Sync vocabulary has two layers — attempt outcome is not the stored field:

| Layer               | Values                                                          | Behavior                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stored `syncStatus` | `synced`, `error`                                               | Latest snapshot result; `error` carries the failure message.                                                                                                        |
| Attempt outcome     | `updated`, `unchanged`, `failed`, `not_syncable`, `not_current` | `updated` refreshed; `unchanged` matched; `failed` adapter/deleted/fetch threw (sets `error`); `not_syncable` no external identity; `not_current` replaced primary. |

## Regression

`regressed` requires a **new occurrence after `resolvedAt`**; backfills cannot cause it. Verify the
trace postdates the deploy, conversation id matches, the mechanism is the same (not a new issue),
and a reopened/failing external item was synced.

## Rule run statuses

Runs are projected from the `conversation_analysis_run` span — no Runs store.

| Status                     | Cause                                                                            | Action                                                         |
| -------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `skipped`                  | No enabled Rule matched or keyword exclusion.                                    | Enable a Rule / broaden keywords.                              |
| `failed`                   | `model_review_unavailable` / `model_review_error` / `model_review_inconclusive`. | Fail-closed: nothing promoted; check reviewer model and retry. |
| `completed`, zero Findings | Healthy trajectory or all candidates gated.                                      | Expected; inspect funnel counters or `provon diagnose` output. |

Gate vocabulary: [triage and admission](./rules.md#triage-and-admission). Run/funnel endpoints:
[Findings API](../api/findings.md).
