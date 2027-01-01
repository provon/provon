---
description: Guides form the Guide family of Rules; they are delivered to agents as context or skill documents and the agent decides which guides apply to its current task.
updated: 2027-01-01
---

# Guides

Guides are the **Guide** family of Rules. They state the standards the organization expects from
**agent work** and apply to every project in it. Provon does not evaluate work on the platform and
does not collect results: it renders enabled guides into agent context or a skill document, and the
agent decides which guides fit its current task and checks its own work against them.

```mermaid
flowchart LR
  R["Enabled guides"] --> C["Context / Skill<br/>session hook · DSH · MCP · CLI"]
  C --> A["Agent picks the guides that fit its current task"]
  A --> W["Agent checks and fixes its own work"]
```

| Object            | Meaning                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| **Guide**         | A built-in or custom standard: enabled state, title/summary, and configuration or instructions. |
| **GuidesContext** | The enabled guides rendered into bounded agent instructions, or into a Markdown skill document. |

## How guides reach the agent

Guide context comes from the organization's Rules document.
`GET /v1/guides/context` (API key), `GET /v1/projects/:projectId/guides/context` (project
context), and the session-only `GET /v1/organizations/:organizationId/guides/context` render every
enabled guide that has actionable criteria into two bounded forms: a session-context block and a
`SKILL.md` document. Every delivery path uses the same renderer, so hosts see the same standards.
The response carries the enabled `guides`, the `context` block, and the `skill` document.

| Path                | Delivery                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------- |
| Session-start hooks | `hookSpecificOutput.additionalContext` alongside memory context for hosts that accept it. |
| DSH plugin          | A `provon:guides` system-prompt context provider frozen once per session.                 |
| MCP server          | `get_guides_context` returns the context, skill document, and enabled guides on demand.   |
| CLI                 | `provon guides context --format context\|skill` prints either form for any agent session. |
| Skill-aware agent   | Save the `--format skill` output as `SKILL.md` in the agent's skill directory.            |

The context block tells the agent to apply the guides that fit its current task and skip guides
that do not apply. Disabled guides and guides without concrete criteria are not rendered.

## Built-in and custom guides

Provon ships five built-in guides for file naming, required files, documentation terminology,
documentation structure, and UI visual review. Organizations can also add **custom guides** with a
title, instruction text, and optional file scope. Both kinds are managed in **Organization
Settings → Rules → Guide** or through the [unified Rules API](../api/workspace.md#unified-rules).

See [Guide configuration](./configuration.md) for the built-in catalog and custom guide lifecycle,
or [Troubleshooting](./troubleshooting.md) when an agent does not receive a guide.

## Next

[Guide configuration](./configuration.md) · [Troubleshooting](./troubleshooting.md) ·
[Guides API](../api/guides.md)
