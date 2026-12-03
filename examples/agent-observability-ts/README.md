# agent-observability-ts

TypeScript OpenTelemetry agent observability example for Provon.

This example runs a minimal Hono agent that emits an agent root span and a
`tool.kb_lookup` child span over OTLP/HTTP. Use it to verify that an existing
agent can send traces into Provon and appear in Workspace Traces.

## Quickstart

```bash
# 1. start Provon locally on :3000
pnpm dev:once

# 2. in another shell, boot the agent on :3001
PORT=3001 pnpm --filter agent-observability-ts dev

# 3. send a request that creates an agent span and a tool span
curl -X POST http://127.0.0.1:3001/chat \
  -H 'content-type: application/json' \
  -d '{"input":"I want my money back for order #1234"}'
```

By default, the agent exports traces to `http://127.0.0.1:3000/v1/traces`.
Override the base endpoint with `OTEL_EXPORTER_OTLP_ENDPOINT` when Provon is
running elsewhere:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:3000 \
pnpm --filter agent-observability-ts dev
```

Open Provon Workspace Traces and look for the `agent.chat` root span with the
`tool.kb_lookup` child span.
