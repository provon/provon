---
description: Deliver the shared project memory library to agents as one bounded session-start context block from DSH and coding-agent session hooks.
updated: 2026-12-27
---

# Inject memories into agents

Project memory is one **shared, server-owned library**. Agents receive it as one bounded context
block fetched at session start — the DSH plugin and session-start hooks call the same endpoint, so
every teammate's agents see the same memories.

```mermaid
flowchart LR
  M["Shared project memory"] --> EP["GET /memories/context"]
  EP --> D["DSH session<br/>frozen first pre-step"]
  EP --> H["Session-start hook<br/>Claude Code · Cursor · …"]
  D --> A["Agent sees context"]
  H --> A
```

## One context block

`GET /v1/projects/:projectId/memories/context` renders active memories through one shared
contract (`@provon/memory` `planMemoryInjection`): the same header, one bullet per statement,
budget and omission note for every host. Selection order is **pinned first**, then
newest-updated, so a small human-curated top layer stays in the block while the rest stays below
it for on-demand lookup through the Memory API. The block is bounded to 6,000 characters; a single
oversized first entry is clipped and dropped entries are reported in an
`… N more memories omitted …` note. The response returns the records actually represented in the
block.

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

On the first `agent/pre-step` of a session the DSH plugin fetches the project memory context and
freezes it in `systemPrompt.context()` at order `300`. The fetch is best-effort: a missing or
unreachable API contributes no block and never blocks the turn.

The plugin manages the shared library directly through the project API:

```text
/provon remember <statement>          # add to the shared project library
/provon memories                     # list active memories with numbers
/provon forget <number>              # delete one memory for everyone
```

`/provon status` reports the memory mode. Adding or deleting memories requires a project key with
`memory:write`; the default project key includes it.

## Automatic injection with hooks

Claude Code, CodeBuddy, Droid, Qwen Code, Qoder, Kimi Code, ZCode, MiniMax Code, TRAE, WorkBuddy,
and Cursor attach the context block through `hookSpecificOutput.additionalContext` on the
session-start event. The same stdout reply also carries enabled project check rules from
`GET /checks/context`; `--memory-mode` controls memories only:

```bash
provon hook install --memory-mode inject          # session-start context (default)
provon hook install --agent claude-code --memory-mode inject
```

On session start (`SessionStart` / `sessionStart`) the hook calls
`GET /v1/projects/:id/memories/context` with a 4-second timeout and writes the framed block in the
host's nested contract. When no active memory exists the hook writes nothing.

Injection is **best-effort**: any timeout, error, or empty context produces no output, so a memory
outage can never block a session or interfere with the guard path. Re-run install to change the
mode; it is idempotent and replaces only Provon-owned entries.

| Host                                        | Session-start event | Contract                                                     |
| ------------------------------------------- | ------------------- | ------------------------------------------------------------ |
| Claude Code                                 | `SessionStart`      | `hookSpecificOutput.additionalContext`                       |
| CodeBuddy / Qwen / Qoder                    | `SessionStart`      | `hookSpecificOutput.additionalContext`                       |
| Kimi Code / ZCode / MiniMax Code            | `SessionStart`      | `hookSpecificOutput.additionalContext`                       |
| TRAE / WorkBuddy                            | `SessionStart`      | `hookSpecificOutput.additionalContext`                       |
| Droid                                       | `SessionStart`      | `hookSpecificOutput.additionalContext`                       |
| Cursor                                      | `sessionStart`      | Nested `hookSpecificOutput` (Third Party Hooks)              |
| Codex                                       | —                   | No verified stdout context contract; use the Memory REST API |
| OpenCode / Pi / OMP / Antigravity / Copilot | —                   | No context injection yet; use the Memory REST API            |

## Verify

1. Enable a memory rule and wait for a settled-conversation extraction run, or add a memory in
   **Settings → Memories** / with `/provon remember`.
2. Run `provon plugin install dsh --memory-mode inject` (or `provon hook install --memory-mode inject`)
   and start a new session in the project.
3. On the first turn the agent receives the framed project memory block. Archive or delete a memory
   in the Workbench and start a new session to observe the change.

## Troubleshooting

| Symptom                               | Cause                                                              | Fix                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| No context appears in dsh             | Mode is `off`, the library is empty, or the project key is invalid | Reinstall with `--memory-mode inject`; check `/provon status` and **Settings → Memories**. |
| Changes do not appear mid-session     | The block is frozen for prefix-cache stability                     | Start a new session to observe library changes.                                            |
| `/provon remember` reports 403        | Project key lacks `memory:write`                                   | Use a key with `memory:write` (the default project key includes it).                       |
| Hook seems slow at startup            | Context fetch waits up to 4s                                       | Expected bounded wait; failures return immediately.                                        |
| Codex/OpenCode/Pi get no auto context | No verified stdout context contract                                | Query the Memory REST API (`/v1/memories?status=active`).                                  |
