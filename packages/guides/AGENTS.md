# Guides Domain Guide

The guides capability backs the **Guide** rule family (`owner: 'guide'`) in the unified Rules
store. This directory owns Provon's organization guides. Use this guide when changing
built-in guides, rule configuration normalization, canonical rule projection, or
agent-facing context/skill rendering.

## Object model

- **Guide** — a built-in or custom standard with an enabled state and per-guide
  configuration. Canonical `Rule` projection uses trigger `agent_context` and the `agent`
  evaluator; `renderGuidesContext` / `renderGuideSkill` turn enabled guides into agent
  instructions.
- **GuidesContext** — the enabled guides rendered into a bounded session-context block, or
  into a Markdown skill document. Agents decide which guides apply to their current task
  and check their own work against them.

## Boundaries

- Provon never evaluates work itself and does not collect results: there is no
  deliverable, run, gate, or finding model in this package.
- Built-in rules are `file-naming`, `required-files`, `docs-terminology`, `docs-structure`,
  and `ui-visual`.
- `packages/guides` depends only on `@provon/rules` and standard Web APIs. It owns no SQL,
  HTTP, model-provider, CLI, or OTLP decoding concerns.
- One concept has one name repo-wide. Tests sit beside their module as `*.test.ts`; fixtures
  and stubs follow the repository test-boundary conventions.

## Required checks

```bash
pnpm --filter @provon/guides test
pnpm --filter @provon/guides typecheck
pnpm --filter @provon/guides build
```

When a public type or export changes, also run dependent package tests and the root
`pnpm typecheck`.
