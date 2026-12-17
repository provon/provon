# rules

Neutral rule statement contract for Provon.

## Owns

- The domain-free `Rule` statement shape: trigger timing, match selectors, evaluators, adjudication, and generic actions.
- `RuleCapability` binding shape plus pure resolution and validation (`resolveBindings`, `compatibleBindings`, `validateRule`).
- Forward-compatible coercion of unrecognized actions and triggers so newer writers survive older readers.
- The `StoredRule` persistence envelope, where an open `owner`/`bindingId` label carries routing ownership.

## Boundaries

- MUST NOT import or name any product capability domain (guardrails, diagnostics, memory, findings, and so on). Ownership is expressed by the composition-layer capability registry, never by a discriminator on `Rule`.
- MUST stay side-effect free and depend on no workspace package or third-party runtime dependency. It is safe in Node, Workers, the Workbench, and tests.
- Does not execute rules, register detectors, call models, persist anything, or discover plugins. Concrete capability registries and executors live in the composition root and owning domains.
- Action verbs are a closed generic set (`enforce`/`record`/`emit`/`write`); action targets are open strings resolved by registered capabilities. Unknown values are preserved, never coerced into a known member.

## Change Guidance

- Adding a new execution domain requires registering a `RuleCapability` in the composition root, not adding a field or enum member to `Rule`.
- Prefer adding generic selectors/verbs here only when at least two capabilities need them; domain-specific selectors go through `match.extensions`.
- Add focused tests when changing resolution, validation, or unknown-value preservation.
