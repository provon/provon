---
description: Connect any MCP client to Provon with @provon/mcp-server — read traces, conversations, Findings, guardrails, and memories over stdio, with opt-in write tools.
updated: 2026-12-19
---

# MCP Server

`@provon/mcp-server` is a standalone [Model Context Protocol](https://modelcontextprotocol.io/) server that lets a coding agent investigate **one Provon project** — traces, spans, conversations, Findings, guardrails, and memories — through the Provon API. It is an **API client plus MCP transport** (no database or server state), read-only by default; write tools are opt-in.

```mermaid
flowchart LR
  C["MCP client<br/>Claude Code · Codex · Cursor"] -->|"stdio JSON-RPC"| M["@provon/mcp-server"]
  M -->|"project API key"| A["Provon API"]
  A --> T["Traces · Findings · Rules · Memories"]
```

This is the read/investigation companion, not the server-side **MCP gateway** that governs tools your agents call. For blocking decisions use [Agent Hooks](./agent-hooks.md) or the [Guard API & SDK](./sdks.md).

## Requirements and run

- Node.js **22+** and a project API key. Default project keys include the read capabilities: `telemetry:read`, `diagnostics:read`, `rules:read`, `workspace:read`, and `memory:read`; `guard:invoke` is also accepted for guardrail profile reads.
- Set `PROVON_PROJECT_ID` only when the key reaches more than one project; a project-scoped key resolves its project automatically.

```bash
npx -y @provon/mcp-server          # fastest
npm install -g @provon/mcp-server  # then the provon-mcp binary
provon-mcp
```

The server speaks JSON-RPC over stdio; operational errors go to stderr and the key is never logged.

## Configuration

| Variable                   | Required | Default                  | Meaning                                                                          |
| -------------------------- | -------- | ------------------------ | -------------------------------------------------------------------------------- |
| `PROVON_API_KEY`           | yes      | —                        | Project API key; read from env, never written to output.                         |
| `PROVON_API_URL`           | no       | `https://api.provon.dev` | API origin; trailing `/v1` accepted and normalized. Use your self-hosted origin. |
| `PROVON_PROJECT_ID`        | no       | discovered               | Set only when the key can reach multiple projects.                               |
| `PROVON_MCP_TIMEOUT_MS`    | no       | `30000`                  | Per-request timeout in milliseconds.                                             |
| `PROVON_MCP_ENABLE_WRITES` | no       | `false`                  | Register write tools; requires a key with `diagnostics:write`.                   |

## Connect a coding agent

<Tabs group="mcp-client">

<Tab label="Claude Code">

```bash
claude mcp add provon \
  -e PROVON_API_KEY=<your project key> \
  -- npx -y @provon/mcp-server
```

Self-hosted: add `-e PROVON_API_URL=https://your-provon-origin`; multi-project keys add `-e PROVON_PROJECT_ID=<project id>`.

</Tab>

<Tab label="Codex">

`~/.codex/config.toml`:

```toml
[mcp_servers.provon]
command = "npx"
args = ["-y", "@provon/mcp-server"]
env = { PROVON_API_KEY = "<your project key>" }
```

</Tab>

<Tab label="Cursor">

`.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "provon": {
      "command": "npx",
      "args": ["-y", "@provon/mcp-server"],
      "env": { "PROVON_API_KEY": "<your project key>" }
    }
  }
}
```

</Tab>

</Tabs>

Any stdio MCP client can run `npx -y @provon/mcp-server` with the variables above.

## Read-only tools

All default tools are project-scoped and never mutate data:

| Group                    | Tools                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| Project                  | `get_project`                                                                                     |
| Traces                   | `search_traces`, `get_trace`, `get_span`, `get_spans`, `get_trace_stats`                          |
| Conversations            | `list_conversations`, `get_conversation`, `get_conversation_trajectory`, `get_trajectory_content` |
| Observed users           | `list_observed_users`, `get_observed_user`                                                        |
| Findings                 | `list_findings`, `get_finding`, `get_finding_counts`, `get_finding_stats`                         |
| Diagnostics / guardrails | `list_diagnostic_rules`, `get_guardrails`, `get_guardrail_stats`                                  |
| Memories                 | `search_memories`                                                                                 |

`search_memories` takes `query` (title/content/topics), optional `kind` (`user_preference`, `project_convention`, `architecture_decision`, `environment_fact`, `workflow`), and `limit` (1–50, default 20); it returns cited memories.

List/stats tools default to the last 7 days unless `range` is supplied: relative `1h`, `24h`, `7d`, or absolute `"<startMs>-<endMs>"`. List results carry `nextCursor` for pagination. Trace/conversation previews are capped; use `get_span` / `get_spans` for full payloads.

The same evidence is in the [Trace Read API](../api/traces.md), [Findings API](../api/findings.md), and the [CLI trace](../cli/traces.md) / [Findings](../cli/findings.md) commands. Memory search maps to the [Memory API](../api/memories.md).

## Optional write tools

Set `PROVON_MCP_ENABLE_WRITES=true` with a key that includes `diagnostics:write` (the default project key does not):

| Tool                         | Action                                                        |
| ---------------------------- | ------------------------------------------------------------- |
| `review_finding`             | Confirm or dismiss a Finding; a dismissal reason is required. |
| `resolve_finding`            | Mark a Finding resolved or unresolved.                        |
| `handoff_finding`            | Create a GitHub, GitLab, Linear, or Jira work item.           |
| `sync_finding_work_item`     | Refresh one external work item and its Finding state.         |
| `run_conversation_diagnosis` | Enqueue an on-demand diagnosis run.                           |
| `request_rule_backfill`      | Enqueue a historical backfill for a diagnostic rule.          |

Write tools are annotated mutating (`readOnlyHint: false`); `handoff_finding` and `sync_finding_work_item` also declare `openWorldHint: true`.

## Security

- Read tools use `GET`; full trajectory content uses the batch read endpoint because complete messages are addressed by a request body.
- The project-scoped key cannot read another project's traces or Findings.
- Prefer the client's secret/environment mechanism over inline values; never commit keys.
- For self-hosted deployments keep the origin on loopback or behind your reverse proxy per the [self-hosting security guide](../self-hosting/security.md).

## Troubleshooting

| Symptom                                    | Cause                               | Fix                                                                |
| ------------------------------------------ | ----------------------------------- | ------------------------------------------------------------------ |
| Server exits with `Missing PROVON_API_KEY` | Env not passed to the stdio process | Set the key in the client `env` block.                             |
| Tools return `403`                         | Key lacks read capabilities         | Use a default project key or grant `telemetry:read` etc.           |
| `search_memories` denied                   | Key lacks `memory:read`             | Add `memory:read`; default keys include it.                        |
| Only read tools appear                     | Writes disabled by default          | Set `PROVON_MCP_ENABLE_WRITES=true` and a `diagnostics:write` key. |
| Wrong project data                         | Key reaches multiple projects       | Set `PROVON_PROJECT_ID`.                                           |
| Requests time out                          | Slow API or large payloads          | Raise `PROVON_MCP_TIMEOUT_MS`; page with cursors.                  |

## Next

<CardGrid columns="3">
  <Card title="Memory injection" icon="database" href="../memory/injection.md" desc="How search_memories fits hook and DSH injection."/>
  <Card title="Agent hooks" icon="terminal" href="./agent-hooks.md" desc="Synchronous blocking decisions for coding agents."/>
  <Card title="Connect overview" icon="plug" href="./index.md" desc="Compare every integration path."/>
</CardGrid>
