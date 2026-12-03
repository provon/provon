# Facts Domain

## Owns

- Source-agnostic, deterministic facts extracted from `DiagnosticTrajectory`.
- Structured collections, counts, entity bindings, operation results, state preconditions, references, verification coverage, and answer-grounding facts.
- Fact vocabulary and normalization required by proof and evidence closure.

## Boundaries

- Facts describe observed state; they do not classify a FindingType, emit signals, or decide publication.
- Consume the diagnostics trajectory, not raw provider transcripts or persistence records.
- Prefer structured tool arguments/results and event metadata over prose inference.
- Keep domain-specific claim interpretation in `claims/` and configurable wording in `lexicon/`.
- Do not add benchmark case names, source-specific branches, or product policy.

## Changes

- Preserve provenance back to trajectory events for every materialized fact.
- Unresolvable or ambiguous structured data must remain unknown rather than being guessed.
- Add same-stem tests for each fact extractor or reconciliation module.
