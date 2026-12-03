# Lexicon Domain

## Owns

- Compiled, injectable vocabulary used by deterministic diagnostics classification.
- Generic multilingual cue tables for outcomes, verification, mutation, narration, policy, and related concepts.
- Lexicon override and compilation contracts used by Rules and detector environments.

## Boundaries

- Lexicon entries are vocabulary, not detector algorithms or FindingType policy.
- Keep defaults product-neutral, source-neutral, and benchmark-neutral.
- Do not encode case IDs, customer names, task-specific phrases, or provider-specific workarounds.
- Callers consume `CompiledLexicon`; detectors should not maintain duplicate inline phrase lists.
- Structural evidence must remain structural even when no lexical cue matches.

## Changes

- Prefer named tables and cue IDs over anonymous regular expressions.
- Add multilingual positive, negative, and negation tests when extending a table.
- Run rename-invariance and generalization checks for vocabulary changes.
