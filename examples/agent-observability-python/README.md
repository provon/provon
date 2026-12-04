# agent-observability-python

Minimal Python agent that emits one agent run and one tool call to Provon using
the normalized GenAI attributes Provon projects into conversations.

## What It Runs

- `POST /chat` accepts `{"input": "..."}` and returns `{"output": "..."}`.
- The service extracts incoming W3C `traceparent` context.
- The root `agent.chat` span carries `gen_ai.operation.name=invoke_agent`,
  `gen_ai.agent.name`, `gen_ai.conversation.id`, and the user goal.
- The child `tool.kb_lookup` span carries `gen_ai.operation.name=execute_tool`,
  the tool name, call id, arguments, and result.
- Traces are exported over OTLP/HTTP with the project API key.

## Prerequisites

- Provon is running locally on `http://127.0.0.1:3000`.
- A project API key with `telemetry:ingest`. The default project key includes it.
- Python 3.11 or newer.

## Quickstart

From this directory:

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e .

export PROVON_API_KEY=your-project-api-key
python -m agent_observability_python.app
```

The default OTLP endpoint is `http://127.0.0.1:3000`, so traces are sent to
`http://127.0.0.1:3000/v1/traces`. Override it when Provon runs elsewhere:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 \
PROVON_API_KEY=your-project-api-key \
python -m agent_observability_python.app
```

## Send A Chat Request

```bash
curl -s http://127.0.0.1:8000/chat \
  -H 'content-type: application/json' \
  -H 'x-otel-gen-ai-conversation-id: conv-demo-1' \
  -d '{"input":"What evidence will Provon show?"}'
```

Expected response:

```json
{ "output": "Provon will show the agent root span and kb lookup span." }
```

Open Provon Workspace Traces and select `conv-demo-1`. The run appears as an
agent step with a `kb_lookup` tool step.

## Troubleshooting

| Symptom                      | Fix                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `PROVON_API_KEY is required` | Export a project API key with `telemetry:ingest`.                                           |
| Trace never appears          | Check the exporter log; a `401`/`403` means the key is missing or lacks `telemetry:ingest`. |
