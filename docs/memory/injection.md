---
description: Deliver project memories to agents automatically through Claude Code/Cursor session hooks and the DSH plugin, or on demand with the MCP search_memories tool.
updated: 2026-12-19
---

# Inject memories into agents

Extracted memories only help if the agent sees them. Provon offers three delivery mechanisms,
all reading the same `active` memories through one bounded context endpoint.

```mermaid
flowchart LR
  M["Active memories"] --> EP["GET /memories/context?limit=8"]
  EP --> H["Session-start hook<br/>Claude Code · Cursor"]
  EP --> D["DSH pre-step context<br/>query-aware"]
  M --> T["MCP search_memories<br/>any host"]
  H --> A["Agent sees context"]
  D --> A
  T --> A
```

## Choose a mode

Install-time `--memory-mode` controls the path. Both `provon hook install` and
`provon plugin install dsh` default to `mcp`; automatic injection needs `inject` or `both`.

| Mode            | Automatic injection | Retrieval path                                             | Use when                                   |
| --------------- | ------------------- | ---------------------------------------------------------- | ------------------------------------------ |
| `off`           | No                  | None                                                       | You do not want memory in agent sessions.  |
| `mcp` (default) | No                  | `search_memories` via the separately configured MCP server | Agent retrieves only what it needs.        |
| `inject`        | Yes                 | Session-start / pre-step context                           | Relevant context is present automatically. |
| `both`          | Yes                 | Injection plus `search_memories`                           | Maximum coverage.                          |

> [!NOTE]
> `--memory-mode mcp` records the integration mode; it does **not** install the MCP server. Add
> [`@provon/mcp-server`](../connect/mcp-server.md) to the host yourself for `search_memories`.

## Automatic injection with hooks

Claude Code and Cursor support a stdout `additionalContext` contract on session start. Install with
the mode baked into the hook configuration:

```bash
provon hook install --memory-mode inject          # session-start context
provon hook install --memory-mode both            # injection + MCP retrieval
provon hook install --agent claude-code --memory-mode inject
```

On `SessionStart` / `sessionStart`, the hook:

1. Reads the baked project key and origin.
2. Calls `GET /v1/projects/:id/memories/context?limit=8` (4-second timeout).
3. Writes `hookSpecificOutput.additionalContext` in the host's nested contract.

The injection is **best-effort**: any timeout, error, or empty context produces no output, so a
memory outage can never block a session or interfere with the guard path. Re-run install to change
the mode; it is idempotent and replaces only Provon-owned entries.

| Host          | Auto-inject event | Contract                                        |
| ------------- | ----------------- | ----------------------------------------------- |
| Claude Code   | `SessionStart`    | `hookSpecificOutput.additionalContext`          |
| Cursor        | `sessionStart`    | Nested `hookSpecificOutput` (Third Party Hooks) |
| Codex         | —                 | No verified stdout context contract; use MCP    |
| OpenCode / Pi | —                 | Use MCP; plugin injection is not enabled yet    |

> [!NOTE]
> The runtime also understands prompt-submit context events (`UserPromptSubmit` / Cursor
> `beforeSubmitPrompt`) for hosts that emit them, but the current installer registers session-start
> injection only.

## Query-aware injection with DSH

The DeepSeek Harness plugin warms a per-session cache on `agent/pre-step` and contributes the
framed block through `systemPrompt.context` (order 300, after built-in workspace slots). Each step
uses the latest genuine user prompt as the query, so context is relevant to the current request:

```bash
provon plugin install dsh --memory-mode inject
```

See the [DSH plugin guide](../connect/dsh.md) for profile and configuration details.

## On-demand retrieval with MCP

Every MCP-compatible host (including Codex, OpenCode, and Pi) can query memories directly with
the `search_memories` tool from [`@provon/mcp-server`](../connect/mcp-server.md):

```json
{
  "query": "release process",
  "kind": "workflow",
  "limit": 5
}
```

The tool searches title, content, and topics and returns citations. Configure the MCP server with a
project API key that has `memory:read` (the default project key includes it).

## Verify

1. Enable a memory rule and wait for a settled-conversation extraction run; confirm active memories in the Memory library.
2. Start a new Claude Code or Cursor session in the project.
3. Ask a question the memory answers; the session context should contain the framed block.
4. For MCP, call `search_memories` from the agent and confirm cited results.

## Troubleshooting

| Symptom                               | Cause                                                         | Fix                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| No context appears at session start   | Mode is `off`, no active memories, or key lacks `memory:read` | Reinstall with `--memory-mode inject`; check the Memory library and key capabilities.                                       |
| Context is stale or irrelevant        | Upsert/TTL settings or query mismatch                         | Review [memory rules](./rules.md); shorten TTL for fast-changing facts, edit or forget stale memories, and call MCP search. |
| Hook seems slow at startup            | Context fetch waits up to 4s                                  | Expected bounded wait; failures return immediately. Use `mcp` mode to remove it.                                            |
| Codex/OpenCode/Pi get no auto context | No verified injection contract                                | Use `--memory-mode mcp` and configure the MCP server.                                                                       |
