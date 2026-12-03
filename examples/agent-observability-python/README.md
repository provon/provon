# agent-observability-python

Minimal Python agent service that exports OpenTelemetry traces to Provon.

Use this example when you want to see real agent evidence in Provon Workspace
Traces: one root span for the chat request and one child span for a knowledge
base lookup tool call.

## What It Runs

- `POST /chat` accepts `{"input": "..."}` and returns `{"output": "..."}`
- The service creates an `agent.chat` root span.
- The agent creates a `tool.kb_lookup` child span with `tool.name=kb_lookup`.
- Incoming W3C `traceparent` and `baggage` headers are extracted.
- `provon.task_id` and `provon.task_run_id` baggage values are copied onto spans
  when present.
- Traces are exported over OTLP/HTTP to `/v1/traces`.

## Quickstart

From this directory:

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e .
python -m agent_observability_python.app
```

The default OTLP endpoint is `http://127.0.0.1:3000`, so traces are sent to:

```text
http://127.0.0.1:3000/v1/traces
```

Override it if your Provon service is elsewhere:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 \
python -m agent_observability_python.app
```

## Send a Chat Request

```bash
curl -s http://127.0.0.1:8000/chat \
  -H 'content-type: application/json' \
  -H 'baggage: provon.task_id=task_python_demo,provon.task_run_id=run_001' \
  -d '{"input":"What evidence will Provon show?"}'
```

Expected response:

```json
{ "output": "Provon will show the agent root span and kb lookup span." }
```

Open Provon Workspace Traces and look for `service.name=agent-observability-python`.

## Syntax Check

```bash
python -m compileall src
```
