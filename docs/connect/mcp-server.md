---
description: 'Connect coding agents to Provon with the standalone @provon/mcp-server: read traces, conversations, and Findings over stdio MCP, with optional write tools.'
updated: 2026-12-14
---

# MCP Server

The `@provon/mcp-server` package is a standalone [Model Context Protocol](https://modelcontextprotocol.io/) server that lets a coding agent investigate **one Provon project** through the Provon API. It exposes traces, spans, conversations, diagnostic Findings, and guardrail configuration as MCP tools.

It is an **API client plus an MCP transport** — it owns no database, HTTP server, or gateway state. It is read-only by default; mutating tools are opt-in.

This is different from the Provon **MCP gateway** (the server-side surface that governs tools your agents call). The MCP server described here is the read/investigation companion for an agent that already runs against Provon. For blocking decisions, use [Agent Hooks](./agent-hooks.md) or the [Guard API & SDK](./sdks.md).

## Requirements

- Node.js 22 or newer.
- A Provon project API key. Default project keys include the capabilities the read tools need:
  - `telemetry:read` for traces, spans, conversations, users, and stats.
  - `diagnostics:read` for Findings and diagnostic Rules.
  - `rules:read` for the unified Rules document and guardrail profile/summary reads;
    `guardrails:evaluate` is also accepted for guardrail profile reads.
  - `workspace:read` for automatic project discovery.
- For self-hosted Provon, the API origin of your deployment.

The project id is optional: a project-scoped key resolves its single project automatically. Set `PROVON_PROJECT_ID` only when the key can reach more than one project.

## Run it

The server speaks JSON-RPC over stdio, so MCP clients launch it as a local command. The fastest way is `npx`:

```bash
npx -y @provon/mcp-server
```

Or install it globally and use the `provon-mcp` binary:

```bash
npm install -g @provon/mcp-server
provon-mcp
```

## Configuration

Configure the process with environment variables:

| Variable                   | Required | Default                  | Meaning                                                                                      |
| -------------------------- | -------- | ------------------------ | -------------------------------------------------------------------------------------------- |
| `PROVON_API_KEY`           | yes      | —                        | Project API key. Read from the environment, never written to output.                         |
| `PROVON_API_URL`           | no       | `https://api.provon.dev` | Provon API origin. A trailing `/v1` is accepted and normalized. Use your self-hosted origin. |
| `PROVON_PROJECT_ID`        | no       | discovered               | Project id; set only when the key can reach multiple projects.                               |
| `PROVON_MCP_TIMEOUT_MS`    | no       | `30000`                  | Per-request timeout in milliseconds.                                                         |
| `PROVON_MCP_ENABLE_WRITES` | no       | `false`                  | Register the opt-in write tools. Requires a key with `diagnostics:write`.                    |

## Connect a coding agent

### Claude Code

```bash
claude mcp add provon \
  -e PROVON_API_KEY=<your project key> \
  -- npx -y @provon/mcp-server
```

For a self-hosted instance add `-e PROVON_API_URL=https://your-provon-origin`, and add
`-e PROVON_PROJECT_ID=<project id>` when the key reaches more than one project.

### Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.provon]
command = "npx"
args = ["-y", "@provon/mcp-server"]
env = { PROVON_API_KEY = "<your project key>" }
```

### Cursor

`.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "provon": {
      "command": "npx",
      "args": ["-y", "@provon/mcp-server"],
      "env": {
        "PROVON_API_KEY": "<your project key>"
      }
    }
  }
}
```

Any MCP client that supports stdio can run `npx -y @provon/mcp-server` with the environment
variables above. Operational errors are written to stderr; the key is never logged.

## Read-only tools

All default tools are project-scoped and never mutate project data:

- **Project** — `get_project`.
- **Traces** — `search_traces`, `get_trace`, `get_span`, `get_spans`, `get_trace_stats`.
- **Conversations** — `list_conversations`, `get_conversation`,
  `get_conversation_trajectory`, `get_trajectory_content`.
- **Observed users** — `list_observed_users`, `get_observed_user`.
- **Findings** — `list_findings`, `get_finding`, `get_finding_counts`, `get_finding_stats`.
- **Diagnostics and guardrails** — `list_diagnostic_rules`, `get_guardrails`,
  `get_guardrail_stats`. These investigate the unified Rules store through the retained
  diagnostic-rules and guardrail-profile read endpoints; the tool names and response semantics are
  unchanged.

List and statistics tools default to the last 7 days unless a `range` is supplied. Relative windows
accept `1h`, `24h`, and `7d`; absolute windows use `"<startMs>-<endMs>"`. List results carry a
`nextCursor` for pagination. Trace and conversation previews are capped; use `get_span` or
`get_spans` for full payloads.

The same evidence is available through the [Trace Read API](../api/traces.md) and the
[Findings API](../api/findings.md), or from the command line with the
[CLI trace](../cli/traces.md) and [Findings](../cli/findings.md) commands.

## Optional write tools

Set `PROVON_MCP_ENABLE_WRITES=true` and use a key that includes `diagnostics:write` to register:

- `review_finding` — confirm or dismiss a Finding (a dismissal reason is required).
- `resolve_finding` — mark a Finding resolved or unresolved.
- `handoff_finding` — create a GitHub, GitLab, Linear, or Jira work item from a Finding.
- `sync_finding_work_item` — refresh one external work item and its Finding state.
- `run_conversation_diagnosis` — enqueue an on-demand diagnosis run.
- `request_rule_backfill` — enqueue a historical backfill for a diagnostic rule.

The default project API key does not include `diagnostics:write`. Write tools are annotated as
mutating (`readOnlyHint: false`); handoff and sync tools also declare `openWorldHint: true`.

## Security notes

- The server is read-only by default; most reads use `GET`, while full trajectory content uses the
  batch read endpoint because complete messages are addressed by a request body.
- The API key is project-scoped and cannot read another project's traces or Findings.
- Prefer the MCP client's secret/environment mechanism over inline values, and do not commit keys.
- For a self-hosted deployment, keep the origin on loopback or behind your reverse proxy per the
  [self-hosting security guide](../self-hosting/security.md).

## Related

- [Connect your agent](./index.md) — hooks, Guard API/SDKs, and the DSH plugin.
- [Agent hooks](./agent-hooks.md) — synchronous blocking decisions.
- [SDK overview](./sdks.md) — guard decision clients.
- [Findings guide](../findings/index.md) — how Findings are produced and repaired.
