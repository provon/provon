---
description: Send OTLP/HTTP traces from existing SDKs, frameworks, or an OpenTelemetry Collector to Provon — endpoints, environment variables, and complete language examples.
updated: 2026-12-31
---

# OpenTelemetry

Provon accepts standard OTLP/HTTP telemetry: keep your SDK, semantic conventions, and Collector;
Provon adds trace views, guard decisions, and guides.

> [!NOTE]
> OTel is a **passive evidence path** — it cannot block a model/tool call. For real-time enforcement
> use [Agent hooks](../connect/agent-hooks.md) or the [SDKs](../connect/sdks.md).
> Model-backed checks run server-side with the model in **Organization Settings → Models**.

Wire contract: [OTLP/HTTP API](../api/otlp.md). Boundaries/fields: [Trace model](./trace-model.md) ·
[attribute reference](../api/tracing-attributes.md).

## Prerequisites

- API key with `telemetry:ingest` (`telemetry:read` for queries): a project-scoped key targets its
  project, and an organization API key also sends `x-provon-project-id`; network access to the OTLP
  endpoint; OTLP/gRPC is not exposed; a workload that can set env vars and flush before exit.

## Choose a path

| Starting point                      | Path                                           |
| ----------------------------------- | ---------------------------------------------- |
| Already exports OTLP/HTTP           | Change endpoint and auth header                |
| Framework emits OTel GenAI spans    | Keep its instrumentor; verify emitted evidence |
| No tracing yet                      | Add the OTel SDK and manual agent spans        |
| Central policy / fan-out            | Export through a Collector                     |
| Need a synchronous decision         | [SDKs](../connect/sdks.md)                     |
| Local coding agent transcript files | [Agent hooks](../connect/agent-hooks.md)       |

Compatibility is protocol-based: any valid OTLP/HTTP exporter works, but not every instrumentor emits
messages, tool results, participant identity, and terminal outcome. Verify against
[Best practices](./best-practices.md). Avoid two instrumentors for the same model call unless the two
layers are intentional.

## Quick start

```bash
export PROVON_API_KEY="your_api_key"
export PROVON_OTEL_URL="https://<your-provon-otel-origin>/v1"
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="$PROVON_OTEL_URL/traces"
# Organization API keys add the target project: Authorization=Bearer $PROVON_API_KEY,x-provon-project-id=$PROVON_PROJECT_ID
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $PROVON_API_KEY"
export OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf"
export OTEL_RESOURCE_ATTRIBUTES="service.name=support-agent,deployment.environment.name=development"
```

The managed URL already includes `/v1`; use the signal-specific endpoint so the SDK doesn't append a
second `/v1`. The accepted URL is:

```text
POST https://<your-provon-otel-origin>/v1/traces
```

| Setting                    | Support                                                                           |
| -------------------------- | --------------------------------------------------------------------------------- |
| Transport                  | OTLP over HTTP                                                                    |
| Encoding                   | Protobuf or JSON                                                                  |
| Compression                | `gzip`, `deflate`, identity                                                       |
| Authentication             | `Authorization: Bearer <API key>` (+ `x-provon-project-id` for organization keys) |
| Capability                 | `telemetry:ingest`                                                                |
| Default decoded body limit | 10 MiB (after decompression)                                                      |

Local development: `PROVON_OTEL_URL=http://127.0.0.1:3000/v1`. If the SDK needs a complete URL:

```bash
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="https://<your-provon-otel-origin>/v1/traces"
```

Run the agent, flush the exporter, then open the Dashboard Sessions list (or run `provon traces list`).

## Instrumentation examples

<Tabs group="instrumentation">

<Tab label="Python">

```bash
pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http
```

```python
import os

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

provider = TracerProvider(
    resource=Resource.create({"service.name": "support-agent"}),
)
provider.add_span_processor(
    BatchSpanProcessor(
        OTLPSpanExporter(
            endpoint=f"{os.environ['PROVON_OTEL_URL']}/traces",
            headers={"Authorization": f"Bearer {os.environ['PROVON_API_KEY']}"},
        )
    )
)
trace.set_tracer_provider(provider)
```

Call `provider.shutdown()` before a short-lived process exits so the final batch exports.

</Tab>

<Tab label="Node.js">

```bash
pnpm add @opentelemetry/sdk-node @opentelemetry/exporter-trace-otlp-proto \
  @opentelemetry/resources @opentelemetry/semantic-conventions
```

```ts
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';

const sdk = new NodeSDK({
  resource: resourceFromAttributes({
    [ATTR_SERVICE_NAME]: 'support-agent',
  }),
  traceExporter: new OTLPTraceExporter({
    url: `${process.env.PROVON_OTEL_URL}/traces`,
    headers: {
      Authorization: `Bearer ${process.env.PROVON_API_KEY}`,
    },
  }),
});

sdk.start();
```

Initialize the SDK before importing modules that register framework/model-client instrumentation.
Call `await sdk.shutdown()` during graceful termination.

</Tab>

<Tab label="Go">

```bash
go get go.opentelemetry.io/otel go.opentelemetry.io/otel/sdk \
  go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp
```

```go
import (
    "context"
    "log"
    "os"

    "go.opentelemetry.io/otel"
    "go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
    "go.opentelemetry.io/otel/propagation"
    "go.opentelemetry.io/otel/sdk/resource"
    sdktrace "go.opentelemetry.io/otel/sdk/trace"
    semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
)

ctx := context.Background()
exporter, err := otlptracehttp.New(ctx,
    otlptracehttp.WithEndpointURL(os.Getenv("PROVON_OTEL_URL")+"/traces"),
    otlptracehttp.WithHeaders(map[string]string{
        "Authorization": "Bearer " + os.Getenv("PROVON_API_KEY"),
    }),
)
if err != nil {
    log.Fatal(err)
}
provider := sdktrace.NewTracerProvider(
    sdktrace.WithBatcher(exporter),
    sdktrace.WithResource(resource.NewWithAttributes(
        semconv.SchemaURL,
        semconv.ServiceName("support-agent"),
    )),
)
defer func() { _ = provider.Shutdown(context.Background()) }()
otel.SetTracerProvider(provider)
otel.SetTextMapPropagator(propagation.TraceContext{})
```

`PROVON_OTEL_URL` includes `/v1`; the explicit `/traces` suffix prevents a second `/v1`. Shut the
provider down before exit.

</Tab>

<Tab label="Collector">

```yaml
receivers:
  otlp:
    protocols:
      grpc:
      http:

processors:
  memory_limiter:
    check_interval: 1s
    limit_mib: 512
  batch:

exporters:
  otlphttp/provon:
    traces_endpoint: https://<your-provon-otel-origin>/v1/traces
    headers:
      Authorization: Bearer ${env:PROVON_API_KEY}

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [memory_limiter, batch]
      exporters: [otlphttp/provon]
```

Keep the key in the Collector's secret environment, never in source control.

</Tab>

</Tabs>

## Framework order

Enable native instrumentation → point its exporter/Collector at Provon → run one representative
workflow → inspect operation/participant/message/tool/retrieval/usage/error fields → add manual
spans only for missing evidence. Unknown attributes are preserved, but projections and Rules depend
on normalized fields.

## Check-ready span pattern

Valid spans give visibility; Rules additionally need goal, ordered activity, failures, recovery,
and terminal answer. Minimum: stable `service.name`; one bounded run/turn per trace;
`gen_ai.conversation.id` across related traces; preserved parent and tool-call ids; GenAI
message/model/usage/tool/retrieval/error attributes.

Compact pattern — two spans per turn, same conversation id: (1) **root** server-kind span named
after the agent (`agent.chat`) with `invoke_agent`, `gen_ai.agent.name`, goal in
`gen_ai.input.messages`, answer in `gen_ai.output.messages`; (2) a **tool child** per call
(`tool.kb_lookup`) with `execute_tool`, `gen_ai.tool.name`, `.call.id`, `.call.arguments`,
`.call.result`. Extract inbound W3C `traceparent` so inbound/exported spans share a trace.
Structured JSON tool results let deterministic guardrails close cardinality/state contradictions
without a model.

## Raw OTLP request

Verify transport or reproduce an exporter issue with a direct request:

```bash
export PROVON_OTEL_URL="https://<your-provon-otel-origin>/v1"
export PROVON_API_KEY="your_api_key"
# Organization API keys also send: -H "x-provon-project-id: $PROVON_PROJECT_ID"
TRACE_ID="$(openssl rand -hex 16)"
CONVERSATION_ID="otlp-check-$TRACE_ID"
START_NS="$(($(date +%s) * 1000000000))"

curl "$PROVON_OTEL_URL/traces" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  --data-binary @- <<JSON
{
  "resourceSpans": [{
    "resource": { "attributes": [
      { "key": "service.name", "value": { "stringValue": "otlp-check" } }
    ]},
    "scopeSpans": [{
      "scope": { "name": "provon.otlp-check" },
      "spans": [{
        "traceId": "$TRACE_ID",
        "spanId": "$(openssl rand -hex 8)",
        "name": "invoke-agent",
        "kind": 1,
        "startTimeUnixNano": "$START_NS",
        "endTimeUnixNano": "$((START_NS + 1000000))",
        "attributes": [
          { "key": "gen_ai.operation.name", "value": { "stringValue": "invoke_agent" } },
          { "key": "gen_ai.conversation.id", "value": { "stringValue": "$CONVERSATION_ID" } }
        ]
      }]
    }]
  }]
}
JSON
```

Success returns `{"partialSuccess":{},"queued":true,"jobId":"..."}`. Acceptance is not query
readiness.

## Troubleshooting

| Symptom                      | Check                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `401` / `403`                | Key, Bearer header, `telemetry:ingest`, or organization key missing project header |
| No traces                    | OTLP/HTTP not gRPC; flushed; endpoint ends `/v1/traces`                            |
| Only traces, no logs/metrics | Configure each signal pipeline; unsupported signals return `501`                   |
| No conversation grouping     | Add a stable recognized conversation attribute/header                              |
| Rejected request             | Content type, encoding, body size, protobuf availability                           |
| Accepted but missing data    | Background validation errors — [full guide](../get-started/troubleshooting.md)     |

## Next

<CardGrid columns="3">
  <Card title="Production tracing" icon="server" href="./production.md" desc="Sampling, batching, redaction, retention."/>
  <Card title="Trace model" icon="book-open" href="./trace-model.md" desc="Boundaries and attributes."/>
  <Card title="OTLP API" icon="book-marked" href="../api/otlp.md" desc="Status codes and retry contract."/>
</CardGrid>

## Further reading

- [OpenTelemetry concepts](https://opentelemetry.io/docs/concepts/)
- [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/)
