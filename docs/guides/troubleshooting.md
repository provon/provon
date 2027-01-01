---
description: Diagnose missing guides context, guides that are not rendered, and host delivery gaps.
updated: 2027-01-01
---

# Guides troubleshooting

Guides only deliver organization standards to the agent as context or skill; there are no runs or
results to inspect. When the agent does not see a guide, check the guide configuration and the
host delivery path.

## The agent did not receive any guides

1. **Guides are enabled and actionable.** Open **Organization Settings → Rules → Guide** and confirm
   the relevant guide is enabled and has concrete criteria (for example a required-file pattern, a
   visual rubric, or a custom guide with title and instructions). Removing a built-in guide disables
   it and resets its configuration; deleting a custom guide removes it.
2. **The host delivers context.** Run `provon hook install` (or `provon plugin install dsh`) and
   confirm the session-start context includes the organization guides, or call `provon guides
context` / MCP `get_guides_context`. Hosts without session-start context injection must fetch the
   context or skill explicitly.
3. **Check the rendered output.** `GET /v1/guides/context` (API key), or
   `GET /v1/projects/:projectId/guides/context`, or the session-only
   `GET /v1/organizations/:organizationId/guides/context` returns `null` context and skill when no
   enabled guide has actionable criteria. Guides without criteria are intentionally omitted.
   Session-start hooks and the DSH plugin fetch the organization guides whenever the host has an
   API key, including interactive sessions with no project; a host without a key receives nothing.

## A guide is missing from the context

The context is bounded to 6,000 characters. When enabled guides exceed the budget, remaining guides
are replaced by an omission note. Narrow or disable less important guides, or split large guides
into smaller scopes.

## A guide did not apply to the task

Provon does not decide applicability: the agent chooses which delivered guides fit its current
task. Make the guide's scope (`include` / `exclude`) and criteria explicit so the agent can tell
when it applies.

To inspect the current guides an agent will receive, run
[`provon guides context`](../cli/guides.md) or call `GET /v1/guides/context`.
