---
description: Deliver the shared organization and project memory library to agents as one bounded session-start context block from DSH and coding-agent session hooks.
updated: 2026-12-31
---

# Inject memories into agents

Organization memory is one **shared, server-owned library**. Each project consumes organization
(`org`) memories plus its own project-visible (`project`) memories. Agents receive one bounded
context block fetched at session start — the DSH plugin and session-start hooks call the same
endpoint, so every teammate's agents see the same memories.

```mermaid
flowchart LR
  M["Organization memory<br/>org + project visibility"] --> EP["GET /projects/:id/memories/context"]
  EP --> D["DSH task session<br/>frozen first pre-step"]
  EP --> H["Session-start hook<br/>Claude Code · Cursor · …"]
  D --> A["Agent sees context"]
  H --> A
```

## One context block

`GET /v1/projects/:projectId/memories/context` renders the active memories visible to that
project (organization-visible plus project-visible) through one shared contract (`@provon/memory`
`planMemoryInjection`): the same header, one bullet per statement, budget and omission note for
every host. The organization context route
(`GET /v1/organizations/:organizationId/memories/context?projectId=...`) renders the same block
for a chosen project; without `projectId` it includes only organization-visible memories.
Selection order is **pinned first**, then newest-updated, so a small human-curated top layer stays
in the block while the rest stays below it for on-demand lookup through the Memory API. The block
is bounded to 6,000 characters; a single oversized first entry is clipped and dropped entries are
reported in an `… N more memories omitted …` note. The response returns the records actually
represented in the block.

The block is **frozen once per session** so it stays in the stable system-prompt prefix and
preserves prefix caching. Edits made during a session apply to the next session. There is no
per-turn recall layer and no lexical search endpoint — agents that need a specific fact can query
the [Memory API](../api/memories.md) (`GET /memories?q=…&status=active`).

## Choose a mode

Install-time `--memory-mode` controls the hook path. Both `provon hook install` and
`provon plugin install dsh` default to `inject`.

| Mode               | Automatic injection | Retrieval path                                               |
| ------------------ | ------------------- | ------------------------------------------------------------ |
| `inject` (default) | Yes                 | One session-start context block from `GET /memories/context` |
| `off`              | No                  | No memory context is configured.                             |

The memory mode is exactly `off` or `inject`; there is no separate MCP memory mode. Memory reaches
agents through the context endpoint described here or the Memory REST API.

## DSH plugin

The DSH plugin connects an agent to the organization; only a dispatched task session carries a
project (through the task's per-task plugin patch). Interactive sessions have no project, so the
memory context fetch is skipped. Once a session has a project, the first `agent/pre-step` fetches
the memory context for the project and freezes it in `systemPrompt.context()` at order `300`. The fetch is
best-effort: a missing or unreachable API contributes no block and never blocks the turn.

The plugin manages the shared library directly through the project API when a project is bound:

```text
/provon remember <statement>          # add a memory (default project visibility)
/provon memories                     # list active memories with numbers
/provon forget <number>              # delete one memory for everyone
```

`/provon status` reports the memory mode. Adding or deleting memories requires an organization or
project-scoped key with `memory:write`; the default key includes it.

## Automatic injection with hooks

Claude Code, Codex, CodeBuddy, Droid, Qwen Code, Qoder, Kimi Code, ZCode, MiniMax Code, TRAE,
WorkBuddy, and Cursor attach the context block through `hookSpecificOutput.additionalContext` on the
session-start event. The same stdout reply also carries enabled organization guides from
`GET /v1/guides/context`; `--memory-mode` controls memories only:

```bash
provon hook install --memory-mode inject          # session-start context (default)
provon hook install --agent claude-code --memory-mode inject
```

On session start (`SessionStart` / `sessionStart`) the hook calls
`GET /v1/projects/:id/memories/context` with a 4-second timeout and writes the framed block in the
host's nested contract. Interactive hooks are bound to an organization, not a project: sessions
started by the task runner carry the task's project through `PROVON_TASK_TRACE_CONFIG`, while
interactive non-task sessions have no project and skip memory context injection. Organization
guides are fetched from `GET /v1/guides/context` by API key regardless of project. When no active
memory exists the hook contributes no memory block (applicable guides may still be written).

Injection is **best-effort**: any timeout, error, or empty context produces no output, so a memory
outage can never block a session or interfere with the guard path. Re-run install to change the
mode; it is idempotent and replaces only Provon-owned entries.

| Host                                        | Session-start event | Contract                                          |
| ------------------------------------------- | ------------------- | ------------------------------------------------- |
| Claude Code                                 | `SessionStart`      | `hookSpecificOutput.additionalContext`            |
| CodeBuddy / Qwen / Qoder                    | `SessionStart`      | `hookSpecificOutput.additionalContext`            |
| Kimi Code / ZCode / MiniMax Code            | `SessionStart`      | `hookSpecificOutput.additionalContext`            |
| TRAE / WorkBuddy                            | `SessionStart`      | `hookSpecificOutput.additionalContext`            |
| Droid                                       | `SessionStart`      | `hookSpecificOutput.additionalContext`            |
| Cursor                                      | `sessionStart`      | Nested `hookSpecificOutput` (Third Party Hooks)   |
| Codex                                       | `SessionStart`      | `hookSpecificOutput.additionalContext`            |
| OpenCode / Pi / OMP / Antigravity / Copilot | —                   | No context injection yet; use the Memory REST API |

## Verify

1. Enable a memory rule and wait for a settled-conversation extraction run, or add a memory in
   **Organization Settings → Memories** / with `/provon remember`.
2. Run `provon plugin install dsh --memory-mode inject` (or `provon hook install --memory-mode inject`)
   and start a new session in the project.
3. On the first turn the agent receives the framed memory block. Archive or delete a memory
   in the Workbench and start a new session to observe the change.

## Troubleshooting

| Symptom                           | Cause                                                                                        | Fix                                                                                                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No context appears in dsh         | Interactive session (no project), mode is `off`, the library is empty, or the key is invalid | Use a task-dispatched session for project-aware memory context; reinstall with `--memory-mode inject`; check `/provon status` and **Organization Settings → Memories**. |
| Changes do not appear mid-session | The block is frozen for prefix-cache stability                                               | Start a new session to observe library changes.                                                                                                                         |
| `/provon remember` reports 403    | Key lacks `memory:write` or the session has no project                                       | Use a task session and a key with `memory:write` (the default key includes it).                                                                                         |
| Hook seems slow at startup        | Context fetch waits up to 4s                                                                 | Expected bounded wait; failures return immediately.                                                                                                                     |
| OpenCode/Pi get no auto context   | No verified stdout context contract                                                          | Query the Memory REST API (`/v1/memories?status=active`).                                                                                                               |
