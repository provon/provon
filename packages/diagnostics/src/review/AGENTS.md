# Review Domain

## Owns

- The provider-neutral structured model review protocol, request/response schema, and coverage vocabulary.
- Projection of signals into review views; evidence requirements, per-signal evidence closure, fact materialization, task criteria, compressed trajectory context, and structural relations.
- Deterministic admission of verdicts and global discoveries against the closed taxonomy and cited facts.
- The `SignalReviewer` port consumed by diagnosis; hosts provide concrete model clients.

## Boundaries

- Review constructs and validates neutral evidence bundles; it must not expose detector provenance or trust model-created evidence.
- Do not invoke provider SDKs, read deployment configuration, persist results, execute detectors, or decide final Finding publication here.
- Review returns validated proposals and admissions; applying them to mutable diagnosis candidates belongs in `diagnosis/`.
- Generic event/ref lookup belongs in `trajectory/`; Review-specific selection and role assignment belong here.
- Review schemas are versioned cache/protocol formats. Change them deliberately with `versions.ts`.

## Organization

- `context-builder.ts` only merges per-signal closures with bounded global context.
- `evidence-closure.ts`, `evidence-roles.ts`, and `evidence-requirements.ts` own Review-specific evidence selection.
- `fact-materialization.ts` owns event-to-fact conversion; `task-criteria.ts` owns goal, intent, constraint, and completion criteria.
- `review-request.ts` builds the neutral review request and system prompt; `review-response.ts` parses and normalizes reviewer output; `admission.ts` and `discovery-admission.ts` validate it. The `SignalReviewer` port lives in `schema.ts`.
- `decision-request.ts` projects the same neutral bundle into typed choice questions for decision models, and `decision-response.ts` projects their answers back into `SignalVerdict[]`. Decision models cannot author text or cite facts, so a confirmed vote compiles the statement from `ReviewSignalView.mechanicalStatement` (never serialized to the model) and cites the signal's own supporting closure; both paths share the same admission gate.
- Tests follow their implementation files rather than mixing multiple Review modules into one scenario suite.

## Changes

- Update schema, parser, admission tests, cache version, and host reviewers together when the wire format changes.
- Preserve one structured review call per conversation diagnosis.
