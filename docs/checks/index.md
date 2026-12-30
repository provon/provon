---
description: Check rules are delivered to agents as context or skill documents; the agent decides which rules apply to its current task and checks its own work.
updated: 2026-12-30
---

# Checks

Checks state the standards a project expects from **agent work**. Provon does not evaluate work on
the platform and does not collect results: it renders enabled check rules into agent context or a
skill document, and the agent decides which rules fit its current task and checks its own work
against them.

```mermaid
flowchart LR
  R["Enabled CheckRules"] --> C["Context / Skill<br/>session hook · DSH · task prompt · MCP · CLI"]
  C --> A["Agent picks the rules that fit its current task"]
  A --> W["Agent checks and fixes its own work"]
```

| Object           | Meaning                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| **CheckRule**    | A team standard: which files it covers, what it requires, and per-rule configuration.          |
| **CheckContext** | The enabled rules rendered into bounded agent instructions, or into a Markdown skill document. |

## How rules reach the agent

`GET /v1/projects/:projectId/checks/context` renders every enabled rule that has actionable
criteria into two bounded forms: a session-context block and a `SKILL.md` document. Every delivery
path uses the same renderer, so hosts see the same standards.

| Path                | Delivery                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Session-start hooks | `hookSpecificOutput.additionalContext` alongside project memories for hosts that accept it. |
| DSH plugin          | A `provon:checks` system-prompt context provider frozen once per session.                   |
| Dispatched task     | `provon runner` injects the context into the task prompt before the user prompt.            |
| MCP server          | `get_check_context` returns the context, skill document, and enabled rules on demand.       |
| CLI                 | `provon check context [--format context                                                     | skill]` prints either form for any agent session. |
| Skill-aware agent   | Save the `--format skill` output as `SKILL.md` in the agent's skill directory.              |

The context block tells the agent to apply the rules that fit its current task and skip rules that
do not apply. Disabled rules and rules without concrete criteria are not rendered.

## Next

[Check rules](./rules.md) · [Troubleshooting](./troubleshooting.md) ·
[Checks API](../api/checks.md)
