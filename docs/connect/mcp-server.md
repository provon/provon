---
description: Connect any MCP client to Provon with @provon/mcp-server — read traces, conversations, guides, and guardrails over stdio.
updated: 2026-12-31
---

# MCP Server

`@provon/mcp-server` is a standalone [Model Context Protocol](https://modelcontextprotocol.io/) server that lets a coding agent investigate **one Provon project** — traces, spans, conversations, guides/context, and guardrails — through the Provon API. It is an **API client plus MCP transport** (no database or server state) and is read-only.

```mermaid
flowchart LR
  C["MCP client<br/>Claude Code · Codex · Cursor"] -->|"stdio JSON-RPC"| M["@provon/mcp-server"]
  M -->|"API key (project-scoped or organization + project)"| A["Provon API"]
  A --> T["Traces · Guides · Guardrails"]
```

This is the read/investigation companion, not the server-side **MCP gateway** that governs tools your agents call. For blocking decisions use [Agent Hooks](./agent-hooks.md) or the [SDKs](./sdks.md).

## Requirements and run

- Node.js **22+** and an API key. Default keys include the read capabilities the server needs: `telemetry:read`, `guides:read`, and `workspace:read`; `guard:invoke` is also accepted for guardrail profile reads.
- A project-scoped API key resolves its project automatically. An organization API key reaches every project in the organization, so set `PROVON_PROJECT_ID` to choose the target project. Connected agents in Provon Desktop are organization-bound; the MCP server remains a read client for one selected project.

```bash
npx -y @provon/mcp-server          # fastest
npm install -g @provon/mcp-server  # then the provon-mcp binary
provon-mcp
```

The server speaks JSON-RPC over stdio; operational errors go to stderr and the key is never logged.

## Configuration

| Variable                | Required | Default                  | Meaning                                                                                      |
| ----------------------- | -------- | ------------------------ | -------------------------------------------------------------------------------------------- |
| `PROVON_API_KEY`        | yes      | —                        | Organization or project-scoped API key; read from env, never written to output.              |
| `PROVON_API_URL`        | no       | `https://api.provon.dev` | API origin; trailing `/v1` accepted and normalized. Use your self-hosted origin.             |
| `PROVON_PROJECT_ID`     | no       | discovered               | Required for organization keys (they reach every project); optional for project-scoped keys. |
| `PROVON_MCP_TIMEOUT_MS` | no       | `30000`                  | Per-request timeout in milliseconds.                                                         |

## Connect a coding agent

<Tabs group="mcp-client">

<Tab label="Claude Code">

```bash
claude mcp add provon \
  -e PROVON_API_KEY=<your api key> \
  -- npx -y @provon/mcp-server
```

Self-hosted: add `-e PROVON_API_URL=https://your-provon-origin`; organization keys add `-e PROVON_PROJECT_ID=<project id>`.

</Tab>

<Tab label="Codex">

`~/.codex/config.toml`:

```toml
[mcp_servers.provon]
command = "npx"
args = ["-y", "@provon/mcp-server"]
env = { PROVON_API_KEY = "<your api key>" }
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
      "env": { "PROVON_API_KEY": "<your api key>" }
    }
  }
}
```

</Tab>

</Tabs>

Any stdio MCP client can run `npx -y @provon/mcp-server` with the variables above.

## Read-only tools

All default tools are project-scoped and never mutate data:

| Group               | Tools                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------- |
| Project             | `get_project`                                                                                     |
| Traces              | `search_traces`, `get_trace`, `get_span`, `get_spans`, `get_trace_stats`                          |
| Conversations       | `list_conversations`, `get_conversation`, `get_conversation_trajectory`, `get_trajectory_content` |
| Observed users      | `list_observed_users`, `get_observed_user`                                                        |
| Guides / guardrails | `get_guides_context`, `get_guardrails`, `get_guardrail_stats`                                     |

List/stats tools default to the last 7 days unless `range` is supplied: relative `1h`, `24h`, `7d`, or absolute `"<startMs>-<endMs>"`. List results carry `nextCursor` for pagination. Trace/conversation previews are capped; use `get_span` / `get_spans` for full payloads.

`get_guides_context` returns the project's enabled guides rendered as session context and a
Markdown skill document, so MCP-connected agents can apply the guides that fit their current task.
The same evidence is in the [Trace Read API](../api/traces.md) and the [CLI trace](../cli/traces.md) commands. Memories are delivered through session-start context injection and the [Memory API](../api/memories.md); the MCP server does not expose memory tools.

## Security

- All tools use `GET`; full trajectory content uses the batch read endpoint because complete messages are addressed by a request body.
- All tools operate on one project: a project-scoped key cannot read another project's traces, and
  an organization key resolves the project named by `PROVON_PROJECT_ID`.
- Prefer the client's secret/environment mechanism over inline values; never commit keys.
- For self-hosted deployments keep the origin on loopback or behind your reverse proxy per the [self-hosting security guide](../self-hosting/security.md).

## Troubleshooting

| Symptom                                    | Cause                                             | Fix                                                  |
| ------------------------------------------ | ------------------------------------------------- | ---------------------------------------------------- |
| Server exits with `Missing PROVON_API_KEY` | Env not passed to the stdio process               | Set the key in the client `env` block.               |
| Tools return `403`                         | Key lacks read capabilities                       | Use a default API key or grant `telemetry:read` etc. |
| Wrong project data                         | Organization key reaches every project in the org | Set `PROVON_PROJECT_ID`.                             |
| Requests time out                          | Slow API or large payloads                        | Raise `PROVON_MCP_TIMEOUT_MS`; page with cursors.    |

## Next

<CardGrid columns="3">
  <Card title="Memory injection" icon="database" href="../memory/injection.md" desc="How organization and project memory reaches hook and DSH sessions."/>
  <Card title="Agent hooks" icon="terminal" href="./agent-hooks.md" desc="Synchronous blocking decisions for coding agents."/>
  <Card title="Connect overview" icon="plug" href="./index.md" desc="Compare every integration path."/>
</CardGrid>
