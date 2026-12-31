# Checks Domain Guide

The checks capability backs the **Guide** rule family (`owner: 'guide'`) in the unified Rules
store. This directory owns Provon's project check rules. Use this guide when changing
built-in check rules, rule configuration normalization, canonical rule projection, or
agent-facing context/skill rendering.

## Object model

- **CheckRule** — a team standard with a built-in key, enabled state, and per-rule
  configuration. Canonical `Rule` projection uses trigger `agent_context` and the `agent`
  evaluator; `renderCheckContext` / `renderCheckSkill` turn enabled rules into agent
  instructions.
- **CheckContext** — the enabled rules rendered into a bounded session-context block, or
  into a Markdown skill document. Agents decide which rules apply to their current task
  and check their own work against them.

## Boundaries

- Provon never evaluates work itself and does not collect check results: there is no
  deliverable, check-run, gate, or finding model in this package.
- Built-in rules are `file-naming`, `required-files`, `docs-terminology`, `docs-structure`,
  and `ui-visual`.
- `packages/checks` depends only on `@provon/rules` and standard Web APIs. It owns no SQL,
  HTTP, model-provider, CLI, or OTLP decoding concerns.
- One concept has one name repo-wide. Tests sit beside their module as `*.test.ts`; fixtures
  and stubs follow the repository test-boundary conventions.

## Required checks

```bash
pnpm --filter @provon/checks test
pnpm --filter @provon/checks typecheck
pnpm --filter @provon/checks build
```

When a public type or export changes, also run dependent package tests and the root
`pnpm typecheck`.
