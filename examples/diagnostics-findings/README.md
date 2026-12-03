# Diagnostics Findings

Shell example that produces Provon findings from agent traces.

This example demonstrates the full evidence loop:

1. Emit an OpenTelemetry trace tagged with `conversation.id`.
2. Let Provon ingest and project the conversation evidence.
3. Trigger an on-demand diagnostic rule run for the conversation.
4. Poll the findings endpoint until the finding appears (or timeout).

The trace intentionally contains a tool-result contradiction: the agent's final
answer claims there are 5 tickets, but the database query returned 0 results.

## Prerequisites

- Provon is running locally on `http://127.0.0.1:3000`.
- You have a project API key with `diagnostics:read`, `diagnostics:write`, and
  `telemetry:ingest` capabilities. The demo seed creates
  `sk_provon_DemoWorkspace20260903aa` for the demo project.
- Diagnostic rules are enabled for the project. The demo seed enables the
  built-in rules.
- `curl` and `jq` are installed.

## Configure

From this directory:

```sh
export PROVON_API_BASE=http://127.0.0.1:3000
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:3000
export PROVON_PROJECT_ID=your-project-id
export PROVON_API_KEY=your-project-api-key
```

`PROVON_API_BASE` and `OTEL_EXPORTER_OTLP_ENDPOINT` are optional. The script
defaults to:

```text
http://127.0.0.1:3000
```

For the demo-seeded server you can usually use:

```sh
export PROVON_API_KEY=sk_provon_DemoWorkspace20260903aa
# Then look up the seeded project id:
curl -sS -H "authorization: Bearer $PROVON_API_KEY" \
  http://127.0.0.1:3000/v1/projects | jq '.[0].id'
```

Do not commit real API keys. Payload templates under `payloads/` intentionally
contain no credentials.

## Run

```sh
./scripts/produce-findings.sh
```

The script prints each step and either lists the produced finding(s) or
explains that nothing was found before the poll timeout.

## What This Demonstrates

- How to tag OTLP spans so Provon groups them into conversations.
- How to emit GenAI tool-use spans with `input`/`output` attributes.
- How to trigger an on-demand diagnostic run through the Provon API.
- How to poll for newly produced findings.

## Inspect Evidence

After running the script, open Provon Workspace and inspect:

- Traces for the emitted conversation.
- Diagnostics findings for the tool-result contradiction.

## Verify

```sh
sh -n scripts/produce-findings.sh
test -f README.md
test -f scripts/produce-findings.sh
test -f payloads/trace.json
test -f payloads/rule-run.json
```
