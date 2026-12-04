# agent-observability-go

Minimal Go HTTP service that emits one agent run and one tool call to Provon
using the normalized GenAI attributes Provon projects into conversations.

The service exposes:

```text
POST /chat
```

Request:

```json
{ "input": "Can I get a refund?" }
```

Response:

```json
{
  "output": "I checked the knowledge base and found: refunds are available within 30 days when the order has not shipped"
}
```

Each request creates:

- an `agent.chat` root span with `gen_ai.operation.name=invoke_agent`,
  `gen_ai.agent.name`, `gen_ai.conversation.id`, and the user goal;
- a `tool.kb_lookup` child span with `gen_ai.operation.name=execute_tool`, the
  tool name, call id, arguments, and result;
- the final answer in `gen_ai.output.messages` on the root span;
- `service.name=agent-observability-go`.

## Prerequisites

- Provon is running locally on `http://127.0.0.1:3000`.
- A project API key with `telemetry:ingest`. The default project key includes it.
- Go 1.22 or newer.

## Run

```sh
export PROVON_API_KEY=your-project-api-key
go run .
```

The example defaults `OTEL_EXPORTER_OTLP_ENDPOINT` to
`http://127.0.0.1:3000`; the exporter appends `/v1/traces`. Override the endpoint
when needed:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:3000 \
PROVON_API_KEY=your-project-api-key \
go run .
```

Send a chat request:

```sh
curl -s http://127.0.0.1:8080/chat \
  -H 'content-type: application/json' \
  -H 'x-otel-gen-ai-conversation-id: conv-demo-1' \
  -d '{"input":"Can I get a refund?"}'
```

Open Provon Workspace Traces and select `conv-demo-1`. The run appears as an
agent step with a `kb_lookup` tool step.

## Troubleshooting

| Symptom                      | Fix                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `PROVON_API_KEY is required` | Export a project API key with `telemetry:ingest`.                                           |
| Trace never appears          | Check the exporter log; a `401`/`403` means the key is missing or lacks `telemetry:ingest`. |
