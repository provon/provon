# @provon/diagnostics

Platform-neutral diagnostics domain for Provon.

It owns:

- diagnostic projections derived from neutral conversation trajectories owned by `@provon/observability`;
- deterministic fact extraction and diagnostic signal detection;
- diagnosis, Agent review contracts, the Rule execution path, and finding projections;
- provider-neutral Finding repair handoff and external resolution synchronization;
- Rule, Run, and Finding persistence ports.

It does not own:

- OTLP decoding, conversation trajectory contracts, or trace-to-trajectory projection (`@provon/observability`);
- SQL, queues, or concrete stores (`@provon/telemetry-store`, `@provon/meta-store`);
- provider implementations for repair artifacts (`@provon/api`);
- model-provider invocation (`@provon/api`);
- CLI argument parsing or output (`@provon/cli`).

The source-independent execution path is:

```text
OTelSpan[] -> ConversationTrajectoryEvidence -> ConversationDiagnosisEngine -> FindingCandidate[]
```
