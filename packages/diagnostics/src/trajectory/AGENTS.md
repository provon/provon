# Trajectory Domain

## Owns

- `DiagnosticTrajectory`, the diagnostics-internal, lossy, policy-aware read model projected from `ConversationTrajectoryEvidence`.
- Projection, event classification, runtime boundary and completion interpretation, recovery, event roles, and delegated-task lifecycle semantics.
- Execution-trajectory capabilities used by the facts and detectors domains.

## Boundaries

- `ConversationTrajectoryEvidence` remains the primary observability fact input; never replace or mutate that contract here.
- Preserve `conversationId` and other business identities. Do not mechanically rename them to trajectory identifiers.
- Trajectory code may derive diagnostics semantics, but must not emit signals, select FindingTypes, run review, or publish Findings.
- Keep claim-specific parsing in `claims/`, configurable vocabulary in `lexicon/`, and detector policy decisions in `detectors/`.
- Do not export an unqualified `Trajectory` type that could be confused with observability trajectories.

## Changes

- Projection must explicitly document information loss and derived fields.
- Completion and recovery logic are state machines reused by every detector; detectors must not reimplement them locally.
- Run projection, completion, delegation, and detector integration tests after changes.
