# Diagnostics Evaluation Guide

This directory owns Provon's deterministic conversation diagnosis pipeline.
Use this guide when changing diagnosis logic, evidence shaping, normalized or semantic trajectory
derivation, signal detection, issue grouping, review handling, or finding projection.

## What The ATD Diagnosis Evaluation Measures

- The ATD-bench run evaluates the diagnostics engine behavior, not the full product.
- The evaluation path is:
  `ATD diagnosis trace fixture -> scripts/evaluations/diagnosis.ts adapter -> ConversationTrajectoryEvidence -> ConversationDiagnosisEngine -> ATD diagnosis submission JSONL -> ATD diagnosis scorer`.
- It does not directly validate telemetry ingestion, persistence, API routing, or UI behavior.
- The benchmark adapter may contain ATD-specific projection and scoring glue.
- Diagnostics domain code under `packages/diagnostics/src` must stay benchmark-agnostic.

## Run The Main Evaluation

Run from the repository root:

```bash
pnpm eval:diagnosis
```

Default inputs and outputs are controlled by `scripts/evaluations/diagnosis.ts`.
When the default dataset location is not valid for the current workspace, pass explicit paths:

```bash
pnpm eval:diagnosis -- --dataset <atd-bench-repo>/data/v1 --output-stem <atd-bench-repo>/results/provon-baseline.jsonl
```

Main inputs and outputs:

- Dataset: `<atd-bench-repo>/data/v1`
- Cases: flat at `data/v1/cases/<caseId>` (no `split` tier).
- Optional suite: `--suite <name>` (e.g. `smoke`) scopes the run/score to a named subset. Suite membership is read from `<dataset>/suites/<name>.json` (`caseIds`); task.json carries no suite field. Omit `--suite` to run/score the full dataset.
- Submission output (per mode): `<atd-bench-repo>/results/provon-baseline.<coverage>.jsonl` (e.g. `provon-baseline.none.jsonl`)
- Official score output: `<atd-bench-repo>/results/provon-baseline.<coverage>.score.json`
- Resume metadata: `<atd-bench-repo>/results/provon-baseline.<coverage>.meta.json`
- Evaluation script: `scripts/evaluations/diagnosis.ts`

Useful variants:

```bash
pnpm eval:diagnosis -- --limit 10
pnpm eval:diagnosis -- --score false
pnpm eval:diagnosis -- --suite smoke
```

The scorer is invoked through the stable `atd-bench score` CLI from the same checkout selected by
`--atd-bench-dir` / `PROVON_ATD_BENCH_DIR`. Resolution prefers that checkout's workspace
`node_modules/.bin/atd-bench`, then its built `dist/src/cli/index.js` (run via node), and fails if
neither exists; it never falls back to another installation on `PATH` or executes
`src/cli/score.ts` directly. The CLI shape is
`score --dataset <dir> --submission <jsonl> [--suite <name>] [--json]`, where `--json` is a valueless
boolean.

## Read The Result

Track the scorer's aggregate fields first:

- `diagnosisScore`: mean case-level diagnosis score.
- `expectedFindingCount`: grouped gold finding mechanisms.
- `predictedFindingCount`: findings emitted by Provon.
- `matchedFindingCount`: predictions matched by the ATD diagnosis scorer.
- `findingPrecision`, `findingRecall`, `findingF1`: finding recovery quality.
- `evidencePrecision`, `evidenceRecall`, `evidenceF1`: evidence grounding quality.
- `rootCauseAccuracy`: correct root-cause selection rate.
- `cleanAccuracy`: abstention accuracy on clean cases.

The score file also contains per-case matches and component metrics. Treat it as the only scoring
source of truth; the adapter must not maintain a second matcher.

Read `scoredCaseCount`, `sourceScores`, `confidenceIntervals`, and `warnings` before comparing
headline metrics. Cases whose only label depends on hidden simulator state are intentionally not
scored.

## Required Checks For Diagnostics Changes

For most changes in this directory, run:

```bash
pnpm --filter @provon/diagnostics test
pnpm --filter @provon/diagnostics typecheck
pnpm check:diagnostics-generalization
pnpm eval:diagnosis
```

If public types exported from `@provon/diagnostics` changed, also refresh and check dependents:

```bash
pnpm --filter @provon/diagnostics build
pnpm typecheck
```

If persistence, API review formatting, or finding evidence location shape changed, also run:

```bash
pnpm --filter @provon/api test
pnpm --filter @provon/telemetry-store test
```

## Architecture Constraints During Evaluation Work

- Do not improve ATD diagnosis metrics by adding benchmark-specific names, task IDs, source names, or special-case branches to core diagnostics.
- Keep ATD projection and declarative label mapping in `scripts/evaluations/`; the adapter must not infer missing cross-transcript structure or inspect evidence prose to choose a taxonomy label.
- Preserve physical transcript identity, participant attribution, tool call IDs, and structured
  arguments/results in the adapter. Never fabricate a cross-transcript parent chain.
- `ConversationTrajectoryEvent` is the OTel GenAI/MCP-aligned fact layer. Do not add diagnostic semantics to it.
- Derived diagnosis meaning belongs in `trajectory/`, `signals/`, `diagnosis/`, `review/`, and `findings/` according to the per-directory guides.
- Downstream derivation should preserve or increase information. Do not collapse standard operations such as `invoke_agent`, `create_agent`, `invoke_workflow`, `retrieval`, or `execute_tool` into weaker generic labels.
- Production diagnosis **requires a structured model final review** (`reviewCoverage: 'rule_candidates'` or `'whole_trajectory'`): no high-recall candidate becomes a Finding without an explicit reviewer `accept`, and every review failure (missing reviewer/provider/model, timeout, budget exhaustion, unparsable/invalid response, reject, abstain) fails closed with zero published findings while its audit counters are retained. Deterministic evidence from the trajectory still gates and shapes the review (mechanical verification, evidence closure, counter-evidence), but model review is the publication gate in production.
- `reviewCoverage: 'none'` is an explicit, evaluator-only deterministic baseline (offline scoring / local CI) that publishes only mechanically confirmed signals; it is not a production mode and is rejected by the production PATCH/config path. `rule_candidates` (default) makes no model call on a clean trajectory; `whole_trajectory` additionally scans the full trajectory to discover problems no rule surfaced.
- Test layout: same-stem `*.test.ts` beside its implementation; data samples and narrow builders live in the owning module's `__fixtures__/`, interface-stub mocks in `__mocks__/`. There are no shared executable runners, harnesses, or helper modules under any name; each test supplies short local inputs and calls production detectors or concrete pure functions. `__tests__/`, `__fixtures__/`, and `__mocks__/` hold specs, samples, and stubs only, not reusable setup code; a framework bootstrap referenced by a config `setupFiles` entry must not export setup functions. These directories are excluded from package builds and must never be imported by production code; exclusion keeps a file out of the build and does not replace a compliant test-local layout.

## When Metrics Move

- A small metric drop can be acceptable when removing benchmark fitting or improving model boundaries.
- A metric gain is not acceptable if it depends on hardcoded ATD case/source behavior in core.
- When precision drops, inspect unmatched predictions in the score file before adding new detectors.
- When recall drops, inspect zero-match cases and evidence IDs before weakening grouping.
- When `evidenceRecall` drops, first review evidence selection and materialized event choice, not signal count.

## Completion Mode / Terminal Signal

Terminal-answer detectors read one common state machine — `src/trajectory/completion.ts`
(`assessCompletionState`) — instead of re-deriving the run tail ad hoc. The authority is the
**fact-layer completion mode** projected by `@provon/observability` onto
`ConversationTerminalEvidence`:

- `completionMode: final-message | structured-terminal | either | unknown` — what artifact the
  runtime protocol says closes the run. It is read **only** from the explicit
  `provon.conversation.completion_contract` attribute stamped on the authoritative root span;
  absent or illegal value => `unknown`. It is NEVER inferred from the root span's status or from
  whether a final assistant message was observed.
- `authoritativeRunEnded: boolean` — a provable conversation ROOT boundary was observed with
  complete coverage (no sampling gap). A root span's mere existence/close sets this flag but does
  NOT imply any mode. With multiple trace roots and none designated by the completion mode attribute,
  we cannot prove which root bounds the whole conversation, so the flag stays false rather than
  claiming an end from the last arbitrary root.

The diagnostics contract projects that into:

- `final_answer` — the fact layer supplied a self-declared terminal answer (precedence); inspect
  its wording.
- `user_termination` — the user closed the conversation at the true tail (lexicon `userTermination`).
- `structured_handoff` — a successful terminal transfer (`ToolBehaviorCatalog.isTerminalHandoff`) was
  the last work event.
- `abstain` — `unknown_mode`, `structured_terminal`, `run_not_ended`, `runtime_interruption`, or
  `no_activity`. No `no_terminal_answer` signal may publish.
- `confirmed_absent` — the ONLY state a `no_terminal_answer` signal may publish on.

`no_terminal_answer` publishes **only** on `confirmed_absent`, which itself requires **both** an
explicit final-required mode (`final-message` or `either`) **and** `authoritativeRunEnded`, with
complete coverage and no legal tail termination. A fact-layer `unknown` mode is **never
upgraded** by the diagnostics layer: "work happened but no final text" on a runtime that never
declared a final-message requirement (a source with no declared completion protocol, partial
coverage, no provable root boundary, or multiple trace roots none designated) is a mandatory
abstention, not a finding. `structured-terminal` runs close by a machine-readable root-boundary
signal and do not demand a trailing prose answer. There is no source/tool/case special-case: a
generic source abstains because its projection declares `completionMode: 'unknown'`, not because
of a named branch. `final_answer` state feeds `explicit_non_completion` wording
inspection; the protocol's `completed`/`failed` verdict still drives that detector's contradiction
confidence but is not a coverage/handoff/interruption gate.

## Text Regex / Cue Discipline (keep / replace / delete)

- **Kept (generic, structural or deployable vocabulary):**
  - `src/claims/reference-syntax.ts` URL / ticket-id / file-reference regex factories — generic text forms used by provenance detectors.
  - `src/lexicon/defaults.ts` word tables — generic multilingual polarity/action vocabulary; product/benchmark strings stay out by the table's own discipline.
  - `src/detectors/detector-environment.ts` tool-name morphology probes (`create_*`/`get_*`) — structural name cues, `null` = no opinion.
  - `src/trajectory/recovery.ts` concrete-reference extraction — URLs/ids/paths/quoted strings, not prose keywords.
  - `src/detectors/incoherent-answer/incoherent-final-answer.ts` Unicode-script / repetition detectors — script-agnostic structural anomalies.
- **Replaced (inline detector regex → named evidence capability or lexicon table):**
  - Runtime-boundary recognition lives in `src/trajectory/runtime-boundary.ts`; provider policy blocking lives in `src/detectors/safety-policy-block/provider-policy-block.ts`.
  - The browser-action verb list is in the deployable `taskActionNarration` lexicon table; adapters extend narration vocabulary there instead of editing a detector.
- **Deleted:**
  - The bare `title === 'stderr'` special-case in provider policy blocking.
  - Triplicated tail helpers are consolidated in `src/trajectory/completion.ts`.

Metamorphic rename-invariance coverage lives in `test/metamorphic/rename-invariance.metamorphic.test.ts`.
