# agent-observability-ts

TypeScript OpenTelemetry example for Provon. It runs a minimal Hono agent that
emits one agent run and one tool call using the normalized GenAI attributes
Provon projects into conversations.

## Prerequisites

- Provon is running locally on `http://127.0.0.1:3000` (for example
  `pnpm dev:once` from the repository root).
- A project API key with `telemetry:ingest`. The default project key includes it.

## Quickstart

```bash
# 1. Export the project key used by the OTLP exporter
export PROVON_API_KEY=your-project-api-key

# 2. Start Provon locally on :3000
pnpm dev:once

# 3. In another shell from the repository root, boot the agent on :3001
pnpm --filter agent-observability-ts dev

# 4. Send a request that creates an agent span and a tool span
curl -X POST http://127.0.0.1:3001/chat \
  -H 'content-type: application/json' \
  -H 'x-otel-gen-ai-conversation-id: conv-demo-1' \
  -d '{"input":"I want my money back for order #1234"}'
```

By default the agent exports traces to `http://127.0.0.1:3000/v1/traces`.
Override the base endpoint with `OTEL_EXPORTER_OTLP_ENDPOINT` when Provon is
running elsewhere:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:3000 \
PROVON_API_KEY=your-project-api-key \
pnpm --filter agent-observability-ts dev
```

## What It Emits

- An `agent.chat` root span with `gen_ai.operation.name=invoke_agent`,
  `gen_ai.agent.name`, `gen_ai.conversation.id`, and the user goal in
  `gen_ai.input.messages`.
- A `tool.kb_lookup` child span with `gen_ai.operation.name=execute_tool`,
  `gen_ai.tool.name`, `gen_ai.tool.call.id`, arguments, and result.
- The final answer in `gen_ai.output.messages` on the root span.

Open Provon Workspace Traces and select the conversation. The run appears as an
agent step with a `kb_lookup` tool step, and the goal and final answer are
available to Findings.

## Troubleshooting

| Symptom                      | Fix                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `PROVON_API_KEY is required` | Export a project API key with `telemetry:ingest`.                                           |
| Trace never appears          | Check the exporter log; a `401`/`403` means the key is missing or lacks `telemetry:ingest`. |
| Agent port already in use    | Set `PORT` to another port and update the curl command.                                     |
