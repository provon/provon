# Provon MCP

A standalone, read-only MCP server that lets coding agents read Provon traces and Findings from one
project.

This is not the Provon MCP gateway. The gateway governs tools your agents call; this server is a
client of the Provon read API, so an agent can investigate what happened in a project without a
custom integration.

## Tools

| Tool            | What it returns                                                              |
| --------------- | ---------------------------------------------------------------------------- |
| `search_traces` | Compact trace summaries filtered by content, identity, time range, or status |
| `get_trace`     | One trace with a bounded span outline                                        |
| `list_findings` | Current diagnostic Findings with severity, score, and review state           |
| `get_finding`   | One Finding with evidence and conversation occurrence history                |

All tools are project-scoped and read-only.

## Requirements

- Node.js 22 or newer.
- A Provon project API key with `telemetry:read` and `diagnostics:read`. `workspace:read` is also
  needed for automatic project discovery. Default project API keys include all three.
- The project id is optional. A project-scoped key resolves its single project automatically.

## Configuration

| Variable                | Required | Default                  | Meaning                                                                                                    |
| ----------------------- | -------- | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `PROVON_API_URL`        | no       | `https://api.provon.dev` | Provon API origin. A trailing `/v1` is accepted and normalized.                                            |
| `PROVON_API_KEY`        | yes      | —                        | Project API key.                                                                                           |
| `PROVON_PROJECT_ID`     | no       | discovered               | Project id. A project-scoped key resolves its single project; set only if the key can reach more than one. |
| `PROVON_MCP_TIMEOUT_MS` | no       | `30000`                  | Per-request timeout in milliseconds.                                                                       |

## Connect a coding agent

### Claude Code

```bash
claude mcp add provon \
  -e PROVON_API_KEY=<your project key> \
  -- npx -y @provon/mcp-server
```

Add `-e PROVON_API_URL=https://your-provon-origin` for a self-hosted instance, or
`-e PROVON_PROJECT_ID=<project id>` when the key can reach more than one project.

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

### Other clients

Any MCP client that supports stdio can run `npx -y @provon/mcp-server` with the environment
variables above. The process speaks JSON-RPC on stdin/stdout and writes operational errors to
stderr.

## Security

- The server only issues `GET` requests to the configured Provon API.
- The API key is read from the environment and is never written to stdout, logs, or tool output.
- The key is project-scoped; it cannot read another project's traces or Findings.
- Do not commit the key. Prefer the client's secret/environment mechanism over inline values.

## Development

```bash
pnpm --filter @provon/mcp-server build
pnpm --filter @provon/mcp-server test
pnpm --filter @provon/mcp-server typecheck
```

The package entrypoint is `dist/bin.js` (bin name `provon-mcp`); the programmatic API is exported
from `dist/index.js`.
