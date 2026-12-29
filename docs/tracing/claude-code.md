---
description: Send Claude Code's native OpenTelemetry traces to Provon — required beta switches, exporter variables, content privacy flags, verification, and troubleshooting.
updated: 2026-12-19
---

# Claude Code

Claude Code has native OpenTelemetry for metrics, structured logs, and distributed traces. Export its
traces to inspect coding-agent sessions and run conversation checks.

```mermaid
flowchart LR
  CC["Claude Code"] -->|"OTLP/HTTP · /v1/traces"| P["Provon intake"]
  CC -->|"TRACEPARENT"| SH["Bash / PowerShell subprocesses"]
```

> [!TIP]
> For real-time tool-call blocking, use [Agent hooks](../connect/agent-hooks.md). Native OTel adds
> evidence but cannot stop a tool call or model request.

## Choose an evidence path

| Path                                                  | When                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| [Live hooks](../connect/agent-hooks.md) (recommended) | Guard calls and capture the session while Claude Code runs           |
| Native OTel exporter (this page)                      | Advanced live evidence with the enhanced telemetry beta; no blocking |

Live hooks capture during the run; there is no standalone historical transcript backfill command.

## Signals and prerequisites

Only **traces** are required; checks build conversation evidence from spans, and logs/metrics
do not enrich that trajectory automatically.

| Signal  | Upstream  | Recommendation | Provon use                                      |
| ------- | --------- | -------------- | ----------------------------------------------- |
| Traces  | Beta      | Required       | Explorer, conversations, Rules, Findings        |
| Logs    | Supported | Optional       | Independent event search via Telemetry Read API |
| Metrics | Supported | Optional       | Usage/cost/activity queries                     |

Prerequisites: a Provon project, a key with `telemetry:ingest`, a current Claude Code install, and
network access to the OTLP endpoint. Check with `claude --version`.

## Configure trace export

Set these in the shell that launches Claude Code:

```bash
export PROVON_API_KEY="your_project_api_key"
export PROVON_OTEL_URL="https://<your-provon-otel-origin>/v1"

export CLAUDE_CODE_ENABLE_TELEMETRY=1
export CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1

export OTEL_TRACES_EXPORTER=otlp
export OTEL_LOGS_EXPORTER=none
export OTEL_METRICS_EXPORTER=none

export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="$PROVON_OTEL_URL/traces"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $PROVON_API_KEY"
```

Then start Claude Code from the same shell (`claude`). The managed URL includes `/v1`; the complete
endpoint prevents a second `/v1`. Use `http/protobuf`, not `grpc` — Provon exposes only OTLP/HTTP.
Traces require the enhanced telemetry beta switch; without it, use transcript sync/hooks.

## Evidence policy

Default content is privacy-bounded: prompts redacted; tool parameters, file/command details, and tool
I/O omitted; raw Anthropic bodies omitted. The trace still has hierarchy, timing, model, token usage,
tool names, permission decisions, success, and errors.

Opt into only the fields that checks need (they also control span content, even with logs disabled):

```bash
export OTEL_LOG_USER_PROMPTS=1   # actual user goal
export OTEL_LOG_TOOL_DETAILS=1   # parameters / file & command details
```

Tool I/O bodies are far more sensitive — enable only when a Rule needs command output/results:

```bash
export OTEL_LOG_TOOL_CONTENT=1
```

`OTEL_LOG_TOOL_CONTENT` requires tracing and exports file/command/tool content; Claude Code truncates
attributes but truncation is not sanitization. Do **not** enable `OTEL_LOG_RAW_API_BODIES` for normal
use — raw bodies hold full history and aren't needed for exploration/checks.

## Verify

Run one prompt with a model request and a harmless tool call, then exit normally:

```text
Inspect the current directory and summarize its top-level files. Do not modify anything.
```

In the same project open the Dashboard Sessions list → latest interaction; confirm `claude_code.interaction` contains
`claude_code.llm_request` and `claude_code.tool` children with model/token/duration/status/tool
fields, and that content matches the policy if flags are on. A `200` is queued acceptance; summaries
appear asynchronously.

## Trace context and organization rollout

- Active tracing makes Claude Code pass W3C `TRACEPARENT` to Bash/PowerShell subprocesses, so
  instrumented commands can nest spans under the tool span.
- General `OTEL_*` variables are **not** forwarded to Bash tools, hooks, MCP servers, or language
  servers — configure those separately so the key/destination aren't inherited by every process.
- Agent SDK and non-interactive `claude -p` accept inbound `TRACEPARENT`/`TRACESTATE`, joining the
  interaction span to a caller's trace.
- Admins can lock exporter type/endpoint/protocol/credentials via managed settings (they override
  developer values); distribute the key through the org secret system, never a repo settings file.
  See [administrator configuration](https://code.claude.com/docs/en/monitoring-usage#administrator-configuration).

<Tabs group="cc-target">

<Tab label="Local Node runtime">

```bash
export PROVON_OTEL_URL="http://127.0.0.1:3000/v1"
```

Resolves to `http://127.0.0.1:3000/v1/traces`.

</Tab>

<Tab label="Other self-hosted">

Use the deployment's public OTLP/HTTP signal base (`https://<your-provon-otel-origin>/v1`) and the
matching `/traces` endpoint.

</Tab>

</Tabs>

## Troubleshooting

| Symptom                | Fix                                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No trace arrives       | Set both `CLAUDE_CODE_ENABLE_TELEMETRY=1` and `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1`; `OTEL_TRACES_EXPORTER=otlp`; endpoint ends exactly `/v1/traces`; protocol `http/protobuf`; restart; run `claude --debug`. |
| `401` / `403`          | Header expands to `Authorization=Bearer <key>`; key belongs to the project and has `telemetry:ingest`; don't use an Anthropic key.                                                                               |
| Content is redacted    | Default behavior; enable `OTEL_LOG_USER_PROMPTS` / `OTEL_LOG_TOOL_DETAILS` only as needed, or use transcript sync.                                                                                               |
| Check evidence is weak | Check identity, prompts, model/tool spans, errors, recovery, outcome against [Best practices](./best-practices.md); native support doesn't guarantee complete evidence every release.                            |

## Limitations

- Native traces need the enhanced beta switch; otherwise use hooks or transcript sync.
- Content flags expand both evidence and sensitivity; truncation is not redaction.
- `OTEL_*` variables are not forwarded to tools/hooks/MCP/language servers.
- Native protocol support does not guarantee every release emits complete Rule evidence; verify
  against [Best practices](./best-practices.md).

## Next

<CardGrid columns="3">
  <Card title="Agent hooks" icon="terminal" href="../connect/agent-hooks.md" desc="Blocking decisions plus full session capture."/>
  <Card title="Codex native" icon="square-terminal" href="./codex.md" desc="Codex OTLP exporter configuration."/>
  <Card title="OpenTelemetry" icon="route" href="./opentelemetry.md" desc="SDK, Collector, and attribute details."/>
</CardGrid>

## Upstream reference

- [Claude Code monitoring and OpenTelemetry](https://code.claude.com/docs/en/monitoring-usage)
