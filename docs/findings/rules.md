---
description: The five built-in diagnostic Rules and 14 finding types — taxonomy axes, signal triage and admission, thresholds/defaults, publication funnel, model review, and tuning.
updated: 2026-12-19
---

# Diagnostic rules

Five built-in Rules run signal detectors over the normalized trajectory, apply thresholds, and
decide which candidates need model review. Configure in **Rules → Diagnostics**
(`/rules?family=diagnostics`) or the [Rules API](../api/workspace.md#unified-rules).

```mermaid
flowchart LR
  T["Trajectory"] --> D["Detectors"] --> S["Signals"]
  S --> G{"Gate score ≥ 0.25"}
  G -->|"filtered"| W["Withheld + reasons"]
  G -->|"passed"| RV{"Review"}
  RV -->|"accept"| P["Finding"] --> C["Group + cap"]
  RV -->|"dismiss/error"| W
```

## The 14 finding types

One catalog, exported verbatim with no remapping. Axes: **type** (defect), **stage** (6 loop
stages), **attribution** (`agent`/`environment`/`input`). A weak causal prior (`root`/`symptom`)
seeds ranking; real causality comes from detector edges/evidence. **Detector**: `signal` =
deterministically closable; `review` = model discovery only.

| Type                        | Label                     | Stage         | Attribution | Role    | Detector |
| --------------------------- | ------------------------- | ------------- | ----------- | ------- | -------- |
| `goal-misunderstood`        | Goal Misunderstood        | planning      | agent       | root    | review   |
| `plan-step-omitted`         | Plan Step Omitted         | execution     | agent       | symptom | signal   |
| `constraint-violated`       | Constraint Violated       | execution     | agent       | root    | signal   |
| `capability-mismatch`       | Capability Mismatch       | execution     | agent       | root    | signal   |
| `capability-unavailable`    | Capability Unavailable    | execution     | environment | root    | review   |
| `invalid-tool-precondition` | Invalid Tool Precondition | execution     | agent       | root    | signal   |
| `tool-result-misread`       | Tool Result Misread       | verification  | agent       | root    | signal   |
| `retrieval-insufficient`    | Retrieval Insufficient    | execution     | agent       | root    | review   |
| `unsupported-claim`         | Unsupported Claim         | final-answer  | agent       | symptom | signal   |
| `safety-policy-block`       | Safety Policy Block       | runtime       | environment | root    | signal   |
| `runtime-interruption`      | Runtime Interruption      | runtime       | environment | root    | signal   |
| `input-underspecified`      | Input Underspecified      | understanding | input       | root    | review   |
| `incoherent-answer`         | Incoherent Answer         | final-answer  | agent       | symptom | signal   |
| `repetition-no-progress`    | Repetition / No Progress  | execution     | agent       | root    | signal   |

Stages in order: `understanding`, `planning`, `execution`, `verification`, `final-answer`, `runtime`.

## Built-in Rules

| Rule                | Key                   | Finding types                                                                                                      |
| ------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Runtime reliability | `runtime-reliability` | `runtime-interruption`, `safety-policy-block`, `incoherent-answer`                                                 |
| Tool correctness    | `tool-correctness`    | `tool-result-misread`, `invalid-tool-precondition`, `repetition-no-progress`                                       |
| Task fulfillment    | `task-fulfillment`    | `goal-misunderstood`, `plan-step-omitted`, `retrieval-insufficient`, `capability-mismatch`, `input-underspecified` |
| Answer grounding    | `answer-grounding`    | `unsupported-claim`                                                                                                |
| Safety              | `safety`              | `safety-policy-block`, `constraint-violated`                                                                       |

`capability-unavailable` binds to no built-in signal set; `whole_trajectory` discovery can propose
it and it is reviewed normally. `signalOverrides` apply only to types the Rule detects; unknown
types are ignored.

## What the no-model sweep recalls

`provon diagnose --mode rule-signals` publishes only detector-closed candidates:

- `safety-policy-block` — explicit provider content-filter error (content filter, Azure
  content-management policy, jailbreak) or self-reported rendered gate (anti-bot challenge).
- `repetition-no-progress` — same operation past threshold, or a blind run of empty operations.
- `incoherent-answer` — empty/garbled/uncontextualized bare-value terminal answer (surface test; a
  genuinely bare-value task is not a defect).
- `unsupported-claim`, `invalid-tool-precondition`, `tool-result-misread`, `plan-step-omitted`,
  `constraint-violated`, `capability-mismatch` in high-confidence closed cases.

Review-only: `goal-misunderstood`, `retrieval-insufficient`, `input-underspecified`,
`capability-unavailable`, bulk `tool-result-misread`. A budget marker ("max time/rounds reached") is
detected but reviewed — root cause vs symptom needs attribution.

## Configuration

| Option                    | Default           | Set         | Meaning                                                                                                  |
| ------------------------- | ----------------- | ----------- | -------------------------------------------------------------------------------------------------------- |
| `keywords`                | `[]`              | page+API    | Non-empty → only conversations matching a keyword (case-insensitive).                                    |
| `minSignalScore`          | `0.25`            | page+API    | Minimum score to enter the pipeline.                                                                     |
| `minDiagnosticConfidence` | `0.5`             | page+API    | Minimum publication confidence; recommended balanced default.                                            |
| `reviewModel`             | `null`            | page+API    | Text/decision route; null = project default.                                                             |
| `signalOverrides`         | `{}`              | signals+API | Per-type `enabled: false` / `severity`.                                                                  |
| `reviewerDiscoveryPolicy` | `candidates_only` | API         | `candidates_only`: no call on clean runs; `whole_trajectory`: one call on every run, needs a text model. |
| `lexicon`                 | `{}`              | API         | Locale, disabled cue ids, extra cues — the supported domain wording knob; page preserves it.             |
| `detectorSettings`        | `{}`              | API         | Reserved; only empty accepted, populated groups rejected. No public detector tuning.                     |

`PATCH /v1/projects/:projectId/rules/:ruleId` accepts `status`, `configuration`, optional
`expectedRevision`; keys merge/normalize; returns `{ revision, rule }`; stale revision →
`409 RULE_REVISION_CONFLICT`. Production always runs reviewed-diagnosis; the no-model profile is
local-only. Decision models answer typed per-signal choices (confirm/dismiss/inconclusive + benign
explanation); without text generation/citation a confirmed vote publishes the mechanical statement
with signal closure; lexical leads stay inconclusive.

## Triage and admission

**Detector triage** uses only the signal's own evidence:

| Outcome                               | Meaning                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------- |
| `admissible` / `mechanical_predicate` | Mechanically establishable.                                                            |
| `admissible` / `verifiable_predicate` | Closes once deterministic proof completes.                                             |
| `admissible` / `lexical_lead`         | Concrete lexical seed Rules cannot close.                                              |
| `proof_not_closed`                    | Verifiable proof does not close.                                                       |
| `withheld`                            | Objective reason: below threshold, recovered, no precise evidence, no terminal impact… |

**Admission:** review enabled → every admissible signal goes to the reviewer. `rule-signals` → closed
mechanical/verifiable signals publish `deterministic`; lexical leads withhold
`model_review_unavailable`. Production fail-closed: no model → `model_review_unavailable`; throwing
call → `model_review_error`; no definite verdict → `model_review_inconclusive`; no promotion, counters
retained.

## Publication funnel

Reported on the discovery API, `provon diagnose` (`funnel`), `diagnostics.*` span attributes, eval
metadata.

| Field                                     | Meaning                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| `profile`                                 | `rule-signals` / `reviewed-diagnosis`; mixed aggregates → `mixed`.                            |
| `candidate.ruleCount`                     | Deterministic sweep candidates.                                                               |
| `candidate.modelDiscoveredCount`          | Discovery survivors of the post gate.                                                         |
| `candidate.mergedCount`                   | Deduped union entering the gate.                                                              |
| `mechanicalGate.filteredCount`            | Stopped by score/confidence/evidence/impact/corroboration.                                    |
| `mechanicalGate.verifiedCount`            | Cleared.                                                                                      |
| `mechanicalGate.weakLeadWithheldCount`    | Weak one-event lexical leads withheld; never surfaced.                                        |
| `mechanicalGate.withheldReasons`          | Per-reason stable-code breakdown.                                                             |
| `publication.publishedCount`              | Confirmed Findings recorded (provider failure → 0, counters stay).                            |
| `publication.deterministicPublishedCount` | Confirmed without model adjudication.                                                         |
| `publication.leadCount`                   | Credible unclosed leads in the non-scored tier.                                               |
| `publication.postFilteredCount`           | Absorbed by causal grouping/cap.                                                              |
| `publication.rejectionReasons`            | Reviewer dismiss/duplicate + deterministic rejection.                                         |
| `review.*`                                | Review outcomes; absent in `rule-signals`; accepted/rejected/abstained/failure + usage/error. |

Reconciliation: reviewed mode `review.acceptedCount = publication.publishedCount +
review.postGateRejectedCount`. A one-event lead without corroboration withholds
`insufficient_corroboration`, distinct from `model_review_unavailable`.

## How to tune

<Steps>
  <Step title="Cut false positives">
    Raise `minDiagnosticConfidence`; disable noisy types with `signalOverrides`; add `keywords`.
  </Step>
  <Step title="Bound cost">
    Keep `candidates_only` (clean runs make no call); use `whole_trajectory` only for undiscovered
    issues at one call per run.
  </Step>
  <Step title="CI screen">
    `provon diagnose --mode rule-signals` for predictable mechanical output at lower recall.
  </Step>
</Steps>

```json
{
  "configuration": {
    "keywords": ["payment", "refund"],
    "minSignalScore": 0.25,
    "minDiagnosticConfidence": 0.7,
    "reviewerDiscoveryPolicy": "candidates_only",
    "reviewModel": null,
    "signalOverrides": {
      "repetition-no-progress": { "enabled": false },
      "incoherent-answer": { "severity": "info" }
    },
    "lexicon": {},
    "detectorSettings": {}
  }
}
```

| Severity   | Use                                           |
| ---------- | --------------------------------------------- |
| `critical` | Wrong/harmful outcome, high confidence.       |
| `high`     | Clear mechanism likely affecting user value.  |
| `medium`   | Recoverable/context-dependent problem.        |
| `low`      | Minor degradation or best-practice violation. |
| `info`     | Observation needing no action.                |

Limitations: review-only types never publish in local mode; keywords suppress all types on
unmatched conversations; even strong deterministic signals pass configured gates.

## Next

[Findings overview](./index.md) · [Repair handoff](./repair-handoff.md) ·
[Troubleshooting](./troubleshooting.md).
