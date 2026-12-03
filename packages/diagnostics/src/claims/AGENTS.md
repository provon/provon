# Claims Domain

## Owns

- Deterministic interpretation of claims made in agent output: references, identifiers, key terms, completion claims, and grounding gaps.
- Claim-to-evidence comparison that is reusable across multiple detector categories.
- Syntax-level reference recognition; semantic trajectory interpretation remains in `trajectory/`.

## Boundaries

- Consume `DiagnosticTrajectory` events and deterministic facts; do not read raw OTel or provider transcript formats.
- Do not emit `DiagnosticSignal` or `Finding` objects. Detectors decide whether a claim defect is reportable.
- Do not own generic fact extraction, model review, publication policy, or persistence.
- Keep parsing source-agnostic and benchmark-agnostic. Product-specific vocabulary belongs in `lexicon/` or injected policy.

## Changes

- Keep tests next to the implementation file with the same stem.
- When claim matching changes, run diagnostics tests and the ATD evaluation because evidence precision may move.
