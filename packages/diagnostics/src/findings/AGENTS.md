# Findings Domain

## Owns

- Stable FindingCandidate and persisted Finding contracts, occurrence history, severity, ranking, statistics, and persistence ports.
- Product-facing state such as review status, resolution status, cluster identity, and conversation occurrences.
- Stable contracts used by API, storage, CLI, and Workbench consumers.

## Boundaries

- `diagnosis/finding-candidates/` creates FindingCandidate values; this domain defines their stable meaning and the persistence boundary that turns candidates into Findings.
- Findings are outputs of diagnosis, not inputs to detector, review, causal, or candidate-projection logic.
- Do not perform trajectory parsing, signal detection, model review, Rule matching, or external work-item creation here.
- Store interfaces remain persistence-engine-neutral; concrete SQL and runtime adapters belong outside this package.
- Ranking and statistics may use taxonomy semantics but must not instantiate detectors or rerun diagnosis.
- `work-items/` may consume persisted Findings for repair handoff but must not redefine Finding identity or diagnosis evidence.
- Changes to exported shapes require updating package exports and all workspace consumers.

## Changes

- Keep cluster-level state separate from observation-scoped role and evidence.
- Preserve transactional invariants in downstream stores when changing counters or occurrence semantics.
- Run package build and full workspace typecheck after public contract changes.
