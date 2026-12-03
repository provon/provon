# Agent Observability Go

This example is a minimal Go HTTP service that emits OpenTelemetry traces for an agent request. It is intended to send real agent execution evidence into Provon so you can inspect the run in Workspace Traces.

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

- an agent root span named `agent.chat`
- a child tool span named `tool.kb_lookup`
- `service.name=provon-agent-observability-go`
- `tool.name=kb_lookup` on the tool span
- optional `provon.task_id` and `provon.task_run_id` attributes from W3C baggage,
  with `x-provon-task-id` / `x-provon-task-run-id` headers and environment
  variables as fallback

## Run

Start Provon locally so it can receive OTLP traces, then run:

```sh
go run .
```

The example defaults `OTEL_EXPORTER_OTLP_ENDPOINT` to:

```sh
http://127.0.0.1:3000
```

The OpenTelemetry Go OTLP HTTP exporter sends traces to `/v1/traces` under that endpoint. Override the endpoint when needed:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:3000 go run .
```

Send a chat request:

```sh
curl -s http://127.0.0.1:8080/chat \
  -H 'content-type: application/json' \
  -H 'baggage: provon.task_id=demo-task,provon.task_run_id=demo-run-001' \
  -d '{"input":"Can I get a refund?"}'
```

The legacy `x-provon-task-id` and `x-provon-task-run-id` headers remain
supported when a caller cannot send W3C baggage.

Open Provon Workspace Traces and look for service `provon-agent-observability-go`. The trace should show the agent root span with the knowledge-base lookup child span.

## Verify

```sh
gofmt -w .
go test ./...
go vet ./...
```
