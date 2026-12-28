---
description: Built-in check rules for run blockers, execution checks, and constraint violations — evidence, model review, and tuning.
updated: 2026-12-19
---

# Check rules

Check rules look for problems a team can act on in recorded runs: why work stopped,
what needs to be checked again, or which restriction was violated. Configure in **Rules → Checks**
(`/rules?family=checks`) or the [Rules API](../api/workspace.md#unified-rules).

```mermaid
flowchart LR
  T["Trajectory"] --> D["Detectors"] --> S["Signals"]
  S --> G{"Gate score ≥ 0.25"}
  G -->|"filtered"| W["Withheld + reasons"]
  G -->|"passed"| RV{"Review"}
  RV -->|"accept"| P["Finding"] --> C["Group + cap"]
  RV -->|"dismiss/error"| W
```

## Finding types covered by built-in rules

Each finding has a type, the stage where it surfaced, and a likely source. Causal roles are
judged from evidence in the run. These types can be established by deterministic signals;
production analysis also uses model review.

| Rule                                      | Finding types                                                                                     | What to do                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Run blockers** (`runtime-reliability`)  | `runtime-interruption`, `safety-policy-block`, `capability-mismatch`                              | Check the interrupted step, the provider rejection, or a failed handoff before resuming.                      |
| **Execution checks** (`tool-correctness`) | `invalid-tool-precondition`, `repetition-no-progress`, `tool-result-misread`, `plan-step-omitted` | Fix a prerequisite, stop repeating a failed step, or rerun a check the evidence shows was skipped or misread. |
| **Constraint violations** (`safety`)      | `constraint-violated`                                                                             | Investigate an action that violated an explicit restriction, such as a write during a read-only task.         |

Provider blocks belong to Run blockers: a rejected operation is different from an action that
violated a restriction. Whole-trajectory discovery stays within the categories owned by the
matching rules. `signalOverrides` apply only to types the rule detects.

## What the no-model sweep recalls

`provon check --mode rule-signals` publishes only detector-closed candidates:

- `safety-policy-block` — explicit provider content-filter error (content filter, Azure
  content-management policy, jailbreak) or self-reported rendered gate (anti-bot challenge).
- `repetition-no-progress` — same operation past threshold, or a blind run of empty operations.
- `runtime-interruption` — a recorded operational failure that stopped the run.
- `invalid-tool-precondition`, `tool-result-misread`, `plan-step-omitted`,
  `constraint-violated`, `capability-mismatch` in high-confidence closed cases.

Some tool-result mismatches and handoffs need model review before they can be confirmed.

## Configuration

Use **Historical scan** to run a rule on earlier conversations. **Remove** hides the rule
and resets it to its shipped disabled settings; you can add it again later.

| Option                    | Default           | Set         | Meaning                                                                                                  |
| ------------------------- | ----------------- | ----------- | -------------------------------------------------------------------------------------------------------- |
| `keywords`                | `[]`              | page+API    | Non-empty → only conversations matching a keyword (case-insensitive).                                    |
| `minSignalScore`          | `0.25`            | page+API    | Minimum score to enter the pipeline.                                                                     |
| `minCheckConfidence`      | `0.5`             | page+API    | Minimum publication confidence; recommended balanced default.                                            |
| `reviewModel`             | `null`            | page+API    | Text/decision route; null (or `auto`) routes through Auto Router.                                        |
| `signalOverrides`         | `{}`              | signals+API | Per-type `enabled: false` / `severity`.                                                                  |
| `reviewerDiscoveryPolicy` | `candidates_only` | API         | `candidates_only`: no call on clean runs; `whole_trajectory`: one call on every run, needs a text model. |
| `lexicon`                 | `{}`              | API         | Locale, disabled cue ids, extra cues — the supported domain wording knob; page preserves it.             |
| `detectorSettings`        | `{}`              | API         | Reserved; only empty accepted, populated groups rejected. No public detector tuning.                     |

`PATCH /v1/projects/:projectId/rules/:ruleId` accepts `status`, `configuration`, optional
`expectedRevision`; keys merge/normalize; returns `{ revision, rule }`; stale revision →
`409 RULE_REVISION_CONFLICT`. Production always runs reviewed-check; the no-model profile is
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

Reported on the discovery API, `provon check` (`funnel`), `checks.*` span attributes, eval
metadata.

| Field                                     | Meaning                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| `profile`                                 | `rule-signals` / `reviewed-check`; mixed aggregates → `mixed`.                                |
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
    Raise `minCheckConfidence`; disable noisy types with `signalOverrides`; add `keywords`.
  </Step>
  <Step title="Bound cost">
    Keep `candidates_only` (clean runs make no call); use `whole_trajectory` only for undiscovered
    issues at one call per run.
  </Step>
  <Step title="CI screen">
    `provon check --mode rule-signals` for predictable mechanical output at lower recall.
  </Step>
</Steps>

```json
{
  "configuration": {
    "keywords": ["payment", "refund"],
    "minSignalScore": 0.25,
    "minCheckConfidence": 0.7,
    "reviewerDiscoveryPolicy": "candidates_only",
    "reviewModel": null,
    "signalOverrides": {
      "repetition-no-progress": { "enabled": false },
      "tool-result-misread": { "severity": "info" }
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

Limitations: candidates that need model review do not publish in local mode. Unmatched keywords
skip the rule, and even strong deterministic signals must pass configured gates.

## Next

[Checks overview](./index.md) · [Troubleshooting](./troubleshooting.md) ·
[Checks API](../api/checks.md).
