# Detectors Domain

## Owns

- Concrete deterministic or lexical detectors grouped by the primary `FindingType` they target.
- `catalog.ts`, which owns the immutable finding-type catalog and assembles the global `diagnosticDetectors` registry.
- `DetectorInput`, `DetectorContext`, environment policy, detector settings, observations, cues, and objective publication gates.

## Boundaries

- A detector reads `DiagnosticTrajectory`, the per-conversation `Ledger`, and injected `DetectorEnvironment` through `DetectorContext`.
- `DiagnosticDetector.evaluate()` returns closed `Observation[]`; it may also emit neutral `EvidenceCue`s through `ctx.cue()`.
- Detectors are independent: they do not read prior signals or other detector output.
- Detectors must not read product `DiagnosticRule`s, invoke model review, persist findings, or control the diagnosis pipeline.
- Product Rules select `FindingType` category keys and policy. They never select or invoke individual detectors.
- `diagnosis/` runs the global detector registry once per conversation and scopes observations and review cues to the selected categories.
- Reused capabilities belong in their owning domain (`trajectory/`, `claims/`, `facts/`, or `lexicon/`), not in generic `support`, `common`, `helpers`, or `shared` buckets.
- Each implementation and its same-stem test stay together under its primary `FindingType` directory.

## Adding A Detector

- Give the implementation a specific behavior name without `.rule` or `.cue` suffixes.
- Add it to exactly one family `detectors.ts`; `catalog.ts` assembles those family registries.
- Add a same-stem test file. One test file must cover one implementation module; build short local events/inputs inside that file and call the detector through the real `makeConversation`/`buildLedger`/`defaultDetectorEnvironment` plumbing, rather than adding a shared harness, runner, or helper module under any name. Data samples live in the module's `__fixtures__/`; a port stub shared by a few neighboring tests lives in `__mocks__/` under its responsibility name.
- Emit an `Observation` only for a closed objective fact; emit an `EvidenceCue` when model review is required to decide whether the marker is defective.
- Declare precise evidence references and leave semantic review, causal adjudication, and finding projection to `review/` and `diagnosis/`.
