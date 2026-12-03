# Signals Domain

## Owns

- `DiagnosticSignal`, the unified candidate representation consumed by diagnosis and model review.
- `EvaluatedSignal`, `SignalDecision`, and the structured reasons and handoff data attached to a candidate disposition.
- Evidence-kind, causal-placement, and metadata types used by review, causal adjudication, telemetry, ranking, and Finding projection.

## Layer Relationship

- Detectors directly produce `Observation` and `EvidenceCue`; neither is a Signal.
- A closed `Observation` is projected into a mechanical or verifiable `DiagnosticSignal`.
- An `EvidenceCue` becomes a lexical `DiagnosticSignal` only when the reviewed-diagnosis path materializes review candidates. Cues remain unsurfaced on the `rule-signals` path.
- A `DiagnosticSignal` becomes an `EvaluatedSignal` when diagnosis attaches its authoritative `SignalDecision`, causal placement, root relationship, and pending-review state.
- Confirmed `EvaluatedSignal`s may be projected into Findings. Signals themselves are never persisted Findings.

## Boundaries

- This directory owns intermediate diagnosis types, not detector facts, conversion logic, model protocols, Finding projection, stores, or orchestration.
- Keep it free of concrete detectors, product `DiagnosticRule` configuration, and runtime adapters.
- Signal types may reference trajectory evidence, taxonomy, Finding severity, and Finding observation-role vocabulary.
- Structural assertions belong to `detectors/assertion.ts` and closed facts belong to `Observation`; do not recreate proof or detector-fact models under `signals/`.
- Detector-specific metadata may extend the open metadata record, but keys consumed by the pipeline must be explicitly typed.

## Changes

- `SignalDecision` is the single authoritative candidate lifecycle state; do not introduce parallel status or presentation-tier vocabularies.
- Keep the `Observation`/`EvidenceCue` to `DiagnosticSignal` projection at an explicit boundary rather than letting detectors construct Signals directly.
- Public type changes require a diagnostics build and full workspace typecheck.
