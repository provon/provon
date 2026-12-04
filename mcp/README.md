# Provon MCP

A standalone MCP server, read-only by default, that lets coding agents investigate one Provon
project: traces, conversations, diagnostic Findings, and guardrail configuration. An opt-in write
mode can additionally review or hand off Findings and enqueue diagnosis work.

This is not the Provon MCP gateway. The gateway governs tools your agents call; this server is a
client of the Provon API, so an agent can investigate what happened in a project without a custom
integration.

## Tools

| Tool                          | What it returns                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `get_project`                 | The project this server is scoped to (id, slug, name, role)                         |
| `search_traces`               | Compact trace summaries filtered by content, identity, time range, status, or issue |
| `get_trace`                   | One trace with a bounded span outline and a span cursor                             |
| `get_span`                    | One span's full stored payload, including model messages and tool input/output      |
| `get_spans`                   | Batch read of up to 20 span payloads                                                |
| `get_trace_stats`             | Bucketed trace/error counts plus error and guardrail totals for a time window       |
| `list_conversations`          | Conversation rollups filtered by content, user, structured filters, or time range   |
| `get_conversation`            | The span forest of one conversation across its recent turns, grouped by trace       |
| `get_conversation_trajectory` | Turn-by-turn model calls, tool operations, message previews, and page cursors       |
| `get_trajectory_content`      | Full input/output messages for up to 64 trajectory steps in one batch               |
| `list_observed_users`         | Application users with trace, conversation, error, token, and cost rollups          |
| `get_observed_user`           | One observed application user                                                       |
| `list_findings`               | Current diagnostic Findings with stage, repair handoff/work-item state, and filters |
| `get_finding`                 | One Finding with evidence, occurrence history, review history, and causal relations |
| `get_finding_counts`          | Finding facet counts by queue, severity, stage, and tracker                         |
| `get_finding_stats`           | Bucketed Finding volume, including high-severity counts                             |
| `list_diagnostic_rules`       | Diagnostic rule catalog with enabled state and covered category keys                |
| `get_guardrails`              | Guardrail mode, parallel-check setting, and the rule summary                        |
| `get_guardrail_stats`         | Per-guardrail hit and affected-trace counts for a time window                       |

All default tools are project-scoped and read-only: they never mutate project data. The optional
write tools described below are only registered when `PROVON_MCP_ENABLE_WRITES` is enabled. List and
statistics tools default to the last 7 days unless a `range` is supplied; `range` accepts relative
windows (`1h`, `24h`, `7d`) and absolute `"<startMs>-<endMs>"` windows.

List and outline results carry a `nextCursor` when more rows exist; pass it back as `cursor` to
page. `get_conversation` pages older turns and reports `expectedSpanCount` plus `spansTruncated`, so
a partial span window is never presented as complete. Trace and conversation previews are capped at
400 characters; use `get_span` or `get_spans` for full payloads. Both truncate individual strings
longer than `content_limit` (default 20,000 characters) and report `truncated`.

`search_traces`, `get_trace_stats`, and `list_conversations` accept a structured `filters` array for
columns such as `guardrail_rules`, `provider`, `agent`, `workflow`, `userId`, `conversationId`, and
numeric duration/cost/token thresholds. Supported columns are listed in each tool description.
`include_details` on `get_guardrails` and `list_diagnostic_rules` returns rule parameters and
configuration on request.

Status values are normalized to the filter vocabulary (`ok`, `error`, `unknown`). Trace summaries
include aggregate guardrail hit counts keyed by guardrail plugin id (for example
`provon.guard.pii`). Finding impact is reported as `conversationCount` (distinct conversations) and
`detectionCount` (total detections). Responses over the API size limit return an actionable `413`
hint to reduce `span_limit`, `trace_limit`, or the page size.

## Write tools (opt-in)

Set `PROVON_MCP_ENABLE_WRITES=true` and use a key that includes `diagnostics:write` to register:

| Tool                         | What it does                                                      |
| ---------------------------- | ----------------------------------------------------------------- |
| `review_finding`             | Confirm or dismiss a Finding (a dismissal reason is required)     |
| `resolve_finding`            | Mark a Finding resolved or unresolved                             |
| `handoff_finding`            | Create a GitHub, GitLab, Linear, or Jira work item from a Finding |
| `sync_finding_work_item`     | Refresh one external work item and its Finding state              |
| `run_conversation_diagnosis` | Enqueue an on-demand diagnosis run for one conversation           |
| `request_rule_backfill`      | Enqueue a historical backfill for one diagnostic rule             |

The default project API key does not include `diagnostics:write`. The write tools are annotated
as mutating (`readOnlyHint: false`); `handoff_finding` and `sync_finding_work_item` also declare
`openWorldHint: true`.

## Requirements

- Node.js 22 or newer.
- A Provon project API key with the capabilities for the tools you use:
  - `telemetry:read` for traces, spans, conversations, observed users, trace stats, and
    guardrail stats.
  - `diagnostics:read` for Findings, Finding counts/stats, and diagnostic rules.
  - `guardrails:evaluate` (or `gateway:manage`) for `get_guardrails`.
  - `workspace:read` for automatic project discovery and `get_project`.
    Default project API keys include all of these.
  - `diagnostics:write` only when the optional write tools are enabled.
- The project id is optional. A project-scoped key resolves its single project automatically.

## Configuration

| Variable                   | Required | Default                  | Meaning                                                                                                    |
| -------------------------- | -------- | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `PROVON_API_URL`           | no       | `https://api.provon.dev` | Provon API origin. A trailing `/v1` is accepted and normalized.                                            |
| `PROVON_API_KEY`           | yes      | —                        | Project API key.                                                                                           |
| `PROVON_PROJECT_ID`        | no       | discovered               | Project id. A project-scoped key resolves its single project; set only if the key can reach more than one. |
| `PROVON_MCP_TIMEOUT_MS`    | no       | `30000`                  | Per-request timeout in milliseconds.                                                                       |
| `PROVON_MCP_ENABLE_WRITES` | no       | `false`                  | Register the optional write tools. Requires a key with `diagnostics:write`.                                |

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

- The server is read-only by default: it never creates, updates, or deletes project data. Most
  reads use `GET`; `get_trajectory_content` uses the API's batch read endpoint
  (`POST /trajectory/content`) because full step messages are addressed by a request body.
  Write tools exist only when `PROVON_MCP_ENABLE_WRITES` is enabled and the key carries
  `diagnostics:write`.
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
