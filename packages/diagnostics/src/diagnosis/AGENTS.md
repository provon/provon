# Diagnosis Domain

## Owns

- Conversation-scoped orchestration from source trajectory evidence to detected signals, signal evaluation, optional review execution, causal interpretation, diagnosis outcome, and FindingCandidate generation.
- Diagnosis identity, review cache coordination, fail-closed execution, review result application, audit counters, and funnel telemetry.
- The public `diagnoseConversation` entrypoint and conversation-level input/output contracts.

## Boundaries

- Receive selected category keys and effective policy from `rules/`; do not decide which product Rules match a conversation.
- Invoke detectors through `DiagnosticCatalog`; concrete detector composition belongs in `detectors/catalog.ts`.
- Review bundle construction, evidence closure, task criteria, protocol schemas, and verdict admission belong in `review/`.
- Reusable trajectory evidence resolution belongs in `trajectory/`; stable Finding/FindingCandidate contracts and persistence ports belong in `findings/`.
- Diagnosis generates FindingCandidates but does not persist Findings or create external work items.
- `work-items/` begins only after a persisted Finding exists and must not feed state back into diagnosis.
- Do not own telemetry ingestion, persistence engines, provider clients, or API transport.
- Preserve `conversationId` as business identity while using `DiagnosticTrajectory` as the internal read model.

## Organization

- `diagnose.ts` is the top-level coordinator; keep stage algorithms out of it.
- `detection.ts` owns projection plus detector scheduling.
- `signal-*.ts` owns signal normalization, quality gates, triage, admission, and evaluation.
- `review-execution.ts` invokes the reviewer and coordinates result modules; it must not implement Review content construction.
- `causal/signal-graph.ts` owns Signal-level graph construction and reachability.
- `causal/lifecycle-links.ts` resolves detector-declared lifecycle keys into explicit Signal causal links.
- `causal/root-cause-adjudication.ts` assigns observation-scoped root/symptom roles and selects the diagnosis root cause.
- `diagnosis-outcome.ts` computes conversation outcome and confidence independently of FindingCandidate projection.
- `finding-candidates/` owns only final tier assignment and projection from published EvaluatedSignals to FindingCandidate outputs.
- Tests follow their implementation files; do not recreate cross-module scenario suites inside this directory.

## Changes

- Stages remain deterministic except for the injected reviewer boundary.
- Review failures fail closed; do not introduce alternate FindingCandidate generation paths.
- Run the full diagnostics suite and ATD evaluation for gating, causal, ordering, outcome, or candidate-projection changes.
