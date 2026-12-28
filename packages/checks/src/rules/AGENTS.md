# Rules Domain

## Owns

- Product-facing `CheckRule` definitions, configuration, storage interfaces, conversation run semantics, backfill progress records, keyword indexing, and Rule-set execution.
- Selection of `FindingType` category keys and merging of thresholds, severity overrides, review policy, lexicon overrides, and detector settings.
- Attribution of published findings back to matched product Rules.

## Boundaries

- Rules answer “what should this run inspect and under which policy”; detectors answer “how is an objective marker recognized”.
- Rules never import, instantiate, select, or directly invoke `CheckDetector`s. They pass category keys and merged policy into one conversation-scoped check.
- `check/` runs the global detector registry once. Category keys scope the produced observations and review cues; they do not alter detector registration.
- Multiple matched Rules must be merged before check so detection, review, and finding projection each run once per conversation.
- Conflicting policies fail explicitly; do not silently select one Rule’s configuration.
- Do not place detector algorithms, review parsing, Finding persistence, task transports, scheduling, or runtime adapters here. Concrete check tasks and execution belong in `@provon/api/checks`; queue coordination belongs in the deployment entrypoints.

## Changes

- Keep built-in Rule definitions separate from concrete detector registration in `detectors/catalog.ts` and family `detectors.ts` files.
- Changes to public Rule configuration require API, persistence, UI, and full workspace typechecking.
