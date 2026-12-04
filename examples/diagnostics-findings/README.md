# Diagnostics Findings

Shell example that produces Provon findings from an agent trace.

This example demonstrates the full evidence loop:

1. Emit an OpenTelemetry trace tagged with `gen_ai.conversation.id`.
2. Let Provon ingest and project the conversation evidence.
3. Queue an on-demand diagnostic run for the conversation.
4. Poll the findings endpoint until the finding appears (or timeout).

The trace intentionally contains a tool-result contradiction: the agent's final
answer claims there are 5 tickets, but the database query returned 0 results.

## Prerequisites

- Provon is running locally on `http://127.0.0.1:3000`.
- A project API key with `telemetry:ingest`, `diagnostics:read`, and
  `diagnostics:write`.
- At least one diagnostic Rule enabled for the project.
- `curl`, `jq`, and `openssl` are installed.

## Configure

Authenticate, select the project, and create a key with the capabilities this
example needs:

```sh
provon auth login
provon workspace projects list
provon project use your-project-id

provon api-keys create \
  --name "diagnostics example" \
  --capabilities telemetry:ingest,telemetry:read,diagnostics:read,diagnostics:write
```

Copy the printed secret into `PROVON_API_KEY`. Do not commit real API keys.

```sh
export PROVON_API_BASE=http://127.0.0.1:3000
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:3000
export PROVON_PROJECT_ID=your-project-id
export PROVON_API_KEY=your-project-api-key
```

Enable at least one Rule under **Findings → Rules** in the Workbench. Automatic
diagnosis stays on while any Rule is enabled; this script queues a run explicitly
so it does not wait for the inactivity window.

`PROVON_API_BASE` and `OTEL_EXPORTER_OTLP_ENDPOINT` default to
`http://127.0.0.1:3000`.

## Run

```sh
./scripts/produce-findings.sh
```

The script prints each step and either lists the produced finding(s) or explains
that nothing was found before the poll timeout. A completed run does not always
produce a Finding; healthy conversations and candidates below the configured
threshold are intentionally excluded.

## What This Demonstrates

- How to tag OTLP spans with `gen_ai.conversation.id` so Provon groups them into
  one conversation.
- How to emit an `execute_tool` span with `gen_ai.tool.name`,
  `gen_ai.tool.call.arguments`, and `gen_ai.tool.call.result`.
- How to queue an on-demand diagnostic run through
  `POST /v1/projects/:projectId/diagnostics/analysis-runs`.
- How to poll the findings endpoint and match a finding by conversation id.

## Inspect Evidence

After running the script, open Provon Workspace and inspect:

- Traces for the emitted conversation.
- Findings for the tool-result contradiction.

## Troubleshooting

| Symptom                       | Fix                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `401` or `403`                | Check `PROVON_API_KEY`; the key needs `telemetry:ingest` and `diagnostics:write`.          |
| `404` on the analysis run     | Check `PROVON_PROJECT_ID`; project ids are UUIDs, not project names.                       |
| Trace missing                 | Check the OTLP endpoint and API key; ingest requires a Bearer key with `telemetry:ingest`. |
| No finding before the timeout | Enable a Rule, raise `PROVON_POLL_MAX_ATTEMPTS`, or inspect the run status in Workspace.   |
