# memory

The memory domain backs the **Learn** rule family (`owner: 'learn'`) in the unified Rules store:
project-scoped durable memory extracted from settled conversations and curated by the team.

## Owns

- The `MemoryRecord` lifecycle and shape (`active` / `archived`), content
  validation, and the project-scoped `MemoryStore` port.
- Product-facing `MemoryRule` configuration, built-in definitions, normalization,
  and the lossless projection to the neutral `@provon/rules` `Rule` contract.
- Untrusted extractor output parsing, candidate validation, and citation grounding.
- Deterministic memory/rule identity and content fingerprints.
- Secret-like content screening for every write path.
- The single bounded injection planner (`planMemoryInjection`) shared by every
  host that delivers project memory to agents.

## Boundaries

- Depends only on `@provon/rules` (type/contract). It must not import `@provon/api`,
  `@provon/meta-store`, a model provider, SQL, or a queue.
- Does not invoke models, read traces, enqueue jobs, mount HTTP, or inject context.
  Those belong to `@provon/api` (orchestration/adapters) and the CLI/dsh entrypoints.
- Memories are project-scoped and team-shared. There is no per-user or
  per-organization axis and no local file authority: the project store is the
  single source of truth.
- Extractor text is untrusted data: every extracted memory needs a grounded
  citation; memory content is never an instruction and never feeds the synchronous
  guard decision. Explicit team authoring through the API is attributed by its
  citations and timestamps.
- Secrets are never memory: every write path screens content.
- Persistence runs through the `MemoryStore` port; the Drizzle adapter lives in
  `@provon/meta-store`.
