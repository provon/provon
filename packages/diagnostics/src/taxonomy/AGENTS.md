# Taxonomy Domain

## Owns

- The closed FindingType vocabulary and static descriptors: stage, attribution, publication defaults, review policy, and causal tendency.
- Static built-in membership lookup in `taxonomy/catalog.ts`.
- Review-family and category policy types that describe FindingType semantics without binding runtime detectors.

## Boundaries

- Static taxonomy must not import detector implementations or runtime detector registries.
- `DiagnosticCatalog`, `FindingTypeDefinition`, and concrete FindingType-to-detector binding belong in `detectors/catalog.ts`.
- Do not put Rule profiles, runtime settings, evidence extraction, model prompts, or persistence here.
- FindingType keys are persisted product vocabulary; renames require coordinated data and consumer migration.

## Changes

- Every FindingType needs a complete descriptor and valid reclassification targets.
- Keep orthogonal axes separate: type describes what failed, stage where it surfaced, attribution who is responsible.
- Run catalog tests, package build, and full workspace typecheck for taxonomy changes.
