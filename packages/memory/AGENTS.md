# memory

Rule-driven durable memory extracted from settled agent traces.

## Owns

- The memory vocabulary (`MemoryKind`), the `MemoryRecord` lifecycle and shape,
  and the project-scoped memory store port.
- Product-facing `MemoryRule` configuration, built-in definitions, normalization,
  and the lossless projection to the neutral `@provon/rules` `Rule` contract.
- Untrusted extractor output parsing, candidate validation, and citation grounding.
- Deterministic memory/rule/run identity and content fingerprints.

## Boundaries

- Depends only on `@provon/rules` (type/contract). It must not import `@provon/api`,
  `@provon/meta-store`, a model provider, SQL, or a queue.
- Does not invoke models, read traces, enqueue jobs, mount HTTP, or inject context.
  Those belong to `@provon/api` (orchestration/adapters) and the CLI/dsh entrypoints.
- Memories are project-scoped in phase one. User/org memory axes are not modeled yet.
- Extractor text is untrusted data: every published memory needs a grounded citation;
  memory content is never an instruction and never feeds the synchronous guard decision.
- Persistence runs through the `MemoryStore` port; the Drizzle adapter lives in
  `@provon/meta-store`.
