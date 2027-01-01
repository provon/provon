---
description: Route Codex CLI's native OTel traces to Provon via ~/.codex/config.toml — otel.trace_exporter, headers, privacy settings, Collector hop, and troubleshooting.
updated: 2026-12-19
---

# Codex

Codex has native OpenTelemetry support. Send its traces to Provon to inspect coding-agent sessions
and guard decisions without a wrapper.

```mermaid
flowchart LR
  CX["Codex CLI"] -->|"otlp-http · /v1/traces"| P["Provon intake"]
  CX -->|"key-free hop"| C["Local Collector"]
  C -->|"Bearer header"| P
```

> [!TIP]
> For real-time tool-call blocking, use [Agent hooks](../connect/agent-hooks.md). Native OTel adds
> evidence but cannot stop a tool call or model request.

## Choose a path and signals

| Path                                                  | When                                                                  |
| ----------------------------------------------------- | --------------------------------------------------------------------- |
| [Live hooks](../connect/agent-hooks.md) (recommended) | Guard calls and capture the session while Codex runs                  |
| Native OTel exporter (this page)                      | Current Codex CLI release supports `otel.trace_exporter`; no blocking |

Only traces are required. Logs/metrics are optional and do not enrich the span trajectory
Provon projects; enabling them adds ingest/storage without improving trace views. Live hooks
capture during the run; there is no standalone historical transcript backfill command.

Prerequisites: a Provon project, a key with `telemetry:ingest`, a Codex CLI release whose
[configuration reference](https://developers.openai.com/codex/config-reference) includes
`otel.trace_exporter`, and network access to the endpoint. Check with `codex --version`.

## Configure the trace exporter

Routing belongs in the user-level `~/.codex/config.toml` — Codex ignores `otel` settings in
project-local `.codex/config.toml`. Merge:

```toml
[otel]
environment = "development"
exporter = "none"
log_user_prompt = false

[otel.trace_exporter.otlp-http]
endpoint = "https://<your-provon-otel-origin>/v1/traces"
protocol = "binary"
headers = { Authorization = "Bearer <PROVON_API_KEY>" }
```

Replace `<PROVON_API_KEY>` with an organization or project-scoped API key; an organization key also
needs the project target header. `protocol = "binary"` selects OTLP protobuf over
HTTP; Provon does not expose OTLP/gRPC. The endpoint is a complete signal URL — do not append another
`/v1`. This does not route Codex metrics to Provon; Codex's separate built-in analytics setting is
unchanged. Protect the file after adding the key:

```bash
chmod 600 ~/.codex/config.toml
```

> [!WARNING]
> Exporter headers are static. Do not assume `Authorization = "Bearer ${PROVON_API_KEY}"` expands —
> affected Codex versions send the placeholder literally. If the key must not be stored in
> `config.toml`, send traces to a local Collector without auth; the Collector reads
> `PROVON_API_KEY` from its secret environment, adds the Bearer header, and forwards to Provon. See
> the [Collector tab](./opentelemetry.md#instrumentation-examples).

## Verify

Restart Codex, run one prompt with a model request and tool call, then exit normally so the batch
exporter flushes (`codex`). In the same project open the Dashboard Sessions list → latest Codex trace and confirm
model/tool child spans, stable conversation identity, and model/usage/tool/error/outcome evidence. A
`200` is queued acceptance; summaries appear asynchronously.

## Privacy

Keep `log_user_prompt = false` unless policy explicitly permits prompt storage. Even with prompts
redacted, paths, tool metadata, errors, and output snippets can be sensitive. Use a narrowly scoped
key, an appropriate retention policy, and review one representative trace before org-wide rollout.
Do not enable native OTel and transcript sync for the same live session without a reason — they can
project the same activity as duplicate evidence; pick one primary path.

## Local and self-hosted

<Tabs group="codex-target">

<Tab label="Local Node runtime">

```toml
[otel]
environment = "development"
exporter = "none"
log_user_prompt = false

[otel.trace_exporter.otlp-http]
endpoint = "http://127.0.0.1:3000/v1/traces"
protocol = "binary"
headers = { Authorization = "Bearer <PROVON_API_KEY>" }
```

</Tab>

<Tab label="Other self-hosted">

Use the deployment's public OTLP/HTTP trace URL
(`https://<your-provon-otel-origin>/v1/traces`) with the same block shape.

</Tab>

</Tabs>

## Troubleshooting

| Symptom                | Fix                                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Config rejected        | Update Codex; confirm the config reference includes `otel.trace_exporter`; otherwise use transcript sync.                                                                          |
| `401` / `403`          | Replace the placeholder with the real key; include the `Bearer ` prefix; key belongs to the project with `telemetry:ingest`.                                                       |
| No trace arrives       | Exit normally to flush; endpoint ends exactly `/v1/traces`; use `otlp-http` not `otlp-grpc`; check network policy; route through an approved Collector.                            |
| Check evidence is weak | Check identity, model attributes, tool spans, errors, recovery, outcome against [Best practices](./best-practices.md); use transcript sync for evidence the native exporter omits. |

## Limitations

- Native config needs a Codex release shipping `otel.trace_exporter`; older versions use sync or hooks.
- Static headers do not expand environment variables; a key-free setup needs an authenticated
  Collector hop.
- Native export and sync on one live session can duplicate evidence.
- Codex logs/metrics do not enrich the span trajectory Rules consume.

## Next

<CardGrid columns="3">
  <Card title="Agent hooks" icon="terminal" href="../connect/agent-hooks.md" desc="Blocking decisions plus session capture."/>
  <Card title="Claude Code native" icon="sparkles" href="./claude-code.md" desc="Claude Code OTel variables and policy."/>
  <Card title="OpenTelemetry" icon="route" href="./opentelemetry.md" desc="Collector and SDK configuration."/>
</CardGrid>

## Upstream references

- [Codex advanced configuration](https://developers.openai.com/codex/config-advanced)
- [Codex configuration reference](https://developers.openai.com/codex/config-reference)
- [Codex security, monitoring, and telemetry](https://developers.openai.com/codex/agent-approvals-security)
