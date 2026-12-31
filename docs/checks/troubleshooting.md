---
description: Diagnose missing check context, rules that are not rendered, and host delivery gaps.
updated: 2026-12-31
---

# Checks troubleshooting

Checks only deliver project rules to the agent as context or skill; there are no check runs or
results to inspect. When the agent does not see a rule, check the rule configuration and the host
delivery path.

## The agent did not receive any rules

1. **Rules are enabled and actionable.** Open **Settings → Rules → Checks** and confirm the
   relevant rule is enabled and has concrete criteria (for example a required-file pattern or a
   visual rubric). Removing a rule disables it and resets its configuration.
2. **The host delivers context.** Run `provon hook install` (or `provon plugin install dsh`) and
   confirm the session-start context includes the project check rules, or call `provon check
context` / MCP `get_check_context`. Hosts without session-start context injection must fetch
   the context or skill explicitly.
3. **Check the rendered output.** `GET /v1/projects/:projectId/checks/context` returns `null`
   context and skill when no enabled rule has actionable criteria. Rules without criteria are
   intentionally omitted.

## A rule is missing from the context

The context is bounded to 6,000 characters. When enabled rules exceed the budget, remaining rules
are replaced by an omission note. Narrow or disable less important rules, or split large rules
into smaller scopes.

## A rule did not apply to the task

Provon does not decide applicability: the agent chooses which delivered rules fit its current
task. Make the rule's scope (`include` / `exclude`) and criteria explicit so the agent can tell
when it applies.

To inspect the current rules an agent will receive, run
[`provon check context`](../cli/check.md) or call `GET /v1/projects/:projectId/checks/context`.
