---
description: 'OpenTelemetry for agent traces: send OTLP/HTTP spans from existing SDKs and Collectors, then inspect and diagnose agent runs in Provon.'
updated: 2026-12-12
---

# OpenTelemetry for Agent Traces

Provon accepts standard OTLP/HTTP telemetry. Existing instrumentation can keep its SDK, semantic conventions,
and Collector while Provon adds trace views and conversation diagnosis.

> [!NOTE]
> OpenTelemetry is an advanced, passive ingest path. It adds evidence but cannot block a model call
> or a tool call. For the supported real-time boundaries, use the
> [HTTP API model endpoint](../connect/model-endpoint.md#openai-compatible-chat-completions) for model calls
> and the [guard API/SDK](../connect/sdks.md) or [Agent hooks](../connect/agent-hooks.md) for tool execution.

Use the [HTTP API](../connect/guard-api.md) instead when Provon should route the model call and enforce
request-time policy. Read [Choose an integration](../connect/index.md) first when
choosing an integration.

Use the [OTLP/HTTP API](../api/otlp.md) for the raw request and retry contract before adding an SDK.
Before instrumenting production workloads, define the trace boundary and evidence fields in
[Trace model and instrumentation](./trace-model.md) and the [Tracing attribute reference](../api/tracing-attributes.md).

## Prerequisites

- A project API key with the `telemetry:ingest` capability (`telemetry:read` for later CLI/Workbench queries).
- Network access to the OTLP endpoint; OTLP/gRPC is not exposed.
- A workload that can set environment variables (or Collector configuration) and flush before exit.

## Choose an instrumentation path

| Starting point                             | Recommended path                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Application already exports OTLP/HTTP      | Change the endpoint and authentication header                                                              |
| Framework already emits OTel GenAI spans   | Keep its instrumentor and verify the emitted evidence                                                      |
| Application has no tracing                 | Add the standard OTel SDK and manual agent spans                                                           |
| Team needs central policy and fan-out      | Export through an OpenTelemetry Collector                                                                  |
| Provon should own the model request path   | Use the [HTTP API model endpoint](../connect/model-endpoint.md#openai-compatible-chat-completions) instead |
| Local coding agent writes transcript files | Use [Agent transcript sync](./agent-transcripts.md)                                                        |

Provon compatibility is protocol-based. Any instrumentor that emits valid OTLP/HTTP can send telemetry, but not
every framework emits the messages, tool results, participant identity, and terminal outcome needed by
diagnostic Rules. Verify the result against [Diagnosis-ready tracing](./best-practices.md) before treating an
integration as complete.

## Quick start

Create a project and project API key in the Workbench, then configure the exporter:

```bash
export PROVON_API_KEY="your_project_api_key"
export PROVON_OTEL_URL="https://<your-provon-otel-origin>/v1"
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="$PROVON_OTEL_URL/traces"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $PROVON_API_KEY"
export OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf"
export OTEL_RESOURCE_ATTRIBUTES="service.name=support-agent,deployment.environment.name=development"
```

The managed OTEL URL already includes `/v1`. Use signal-specific exporter endpoints so an SDK does not append a
second `/v1`. Provon accepts:

```text
POST https://<your-provon-otel-origin>/v1/traces
```

### Intake contract

| Setting                    | Support                                   |
| -------------------------- | ----------------------------------------- |
| Transport                  | OTLP over HTTP                            |
| Encoding                   | Protobuf or JSON                          |
| Compression                | `gzip`, `deflate`, or identity            |
| Authentication             | `Authorization: Bearer <project API key>` |
| API-key capability         | `telemetry:ingest`                        |
| Default decoded body limit | 10 MiB (after decompression)              |

OTLP/gRPC is not exposed. A `200` response means the payload was staged and queued; trace summaries can appear
asynchronously. See the [OTLP/HTTP API](../api/otlp.md) for response semantics, limits, status codes, signal
availability, and retry behavior.

For local development, set `PROVON_OTEL_URL` to `http://127.0.0.1:3000/v1`. If the SDK requires a complete trace
URL:

```bash
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="https://<your-provon-otel-origin>/v1/traces"
```

Run the instrumented agent, flush the exporter, then verify the new record under **Traces**.

## Instrumentation examples

<Tabs group="instrumentation">

<Tab label="Python">

Install the OpenTelemetry SDK and OTLP/HTTP exporter:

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

Call `provider.shutdown()` before a short-lived process exits so the final batch is exported.

</Tab>

<Tab label="Node.js">

Install the Node SDK and protobuf OTLP exporter:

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

Initialize the SDK before importing modules that register framework or model-client instrumentation; otherwise
early calls can run before an active tracer provider exists. Call `await sdk.shutdown()` during graceful process
termination.

</Tab>

<Tab label="Go">

Install the OTLP/HTTP exporter and SDK:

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

`PROVON_OTEL_URL` includes `/v1` (for example `https://<your-provon-otel-origin>/v1`); the explicit
`/traces` URL keeps the SDK from appending a second `/v1`. Shut the provider down before a short-lived process
exits so the final batch is exported.

</Tab>

<Tab label="Collector">

Route an existing Collector to Provon when you want centralized batching, retries, sampling, and redaction:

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

Keep the project API key in the Collector's secret environment. Do not place it in source control.

</Tab>

</Tabs>

## Framework and agent SDK integrations

Provon does not require a framework-specific tracing package. An integration is compatible when it can export
valid OTLP/HTTP to Provon. Use this order:

1. Enable the framework's native OpenTelemetry instrumentation when available.
2. Point its OTLP/HTTP exporter or Collector at Provon.
3. Run one representative agent workflow.
4. Inspect the emitted operation, participant, message, tool, retrieval, usage, and error fields.
5. Add manual spans or attributes only for evidence the instrumentor does not emit.

Protocol compatibility does not imply diagnosis readiness. Some instrumentors capture only model requests; others
use legacy or framework-specific attributes. Provon preserves unknown attributes, but built-in projections and
diagnostic Rules depend on the normalized fields in the [Tracing attribute reference](../api/tracing-attributes.md).

Avoid enabling two instrumentors for the same model call. In particular, decide whether the Gateway record and an
application span represent one duplicated operation or two intentional layers of the execution.

## Add diagnosis evidence

Valid OTel spans are enough for trace visibility. Diagnostic Rules additionally need the user goal, ordered
model and tool activity, failures, recovery, and terminal answer. At minimum:

- set a stable resource `service.name`;
- put one bounded agent run or conversation turn in each trace;
- use `gen_ai.conversation.id` across related traces;
- preserve parent span IDs and tool call IDs;
- emit GenAI message, model, usage, tool, retrieval, and error attributes.

See [Trace model and instrumentation](./trace-model.md) for boundaries and naming rules, and the
[Tracing attribute reference](../api/tracing-attributes.md) for exact normalized fields and structured-value
handling.

## Complete agent span pattern

The exporter tabs above configure transport. A diagnosis-ready agent adds two spans per turn with a stable
`gen_ai.conversation.id` on both:

1. A server-kind root span named after the agent (`agent.chat`) with
   `gen_ai.operation.name=invoke_agent`, `gen_ai.agent.name`, the user goal in
   `gen_ai.input.messages`, and the final answer in `gen_ai.output.messages`.
2. An internal child span per tool call (`tool.kb_lookup`) with
   `gen_ai.operation.name=execute_tool`, `gen_ai.tool.name`, `gen_ai.tool.call.id`,
   `gen_ai.tool.call.arguments`, and `gen_ai.tool.call.result`.

Extract the incoming W3C `traceparent` context so inbound and exported spans share a trace, and flush or
shut the provider down before exit. Structured tool results (JSON objects/arrays) let deterministic checks
close cardinality and state contradictions without a model call; a worked contradiction trace is in
[Findings](../findings/index.md#worked-example-a-count-contradiction). The exact attribute vocabulary and
structured-value handling live in [Trace model](./trace-model.md) and the
[Tracing attribute reference](../api/tracing-attributes.md).

## Direct OTLP request

Use a raw request when you need to verify transport or reproduce an exporter issue:

```bash
export PROVON_OTEL_URL="https://<your-provon-otel-origin>/v1"
export PROVON_API_KEY="your_project_api_key"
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

A successful request returns `{"partialSuccess":{},"queued":true,"jobId":"..."}`. Acceptance is not
query readiness; see the [OTLP/HTTP API](../api/otlp.md) for the delivery contract.

## Production

Use [Production tracing](./production.md) to choose conversation-consistent sampling; SDK or Collector batching
and retry; payload bounds and source-side redaction; raw payload and data retention; and environment and API-key
isolation.

## Troubleshooting

| Symptom                      | Check                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `401` or `403`               | Project API key, Bearer header, and `telemetry:ingest` capability                                  |
| No traces                    | OTLP/HTTP (not gRPC); exporter flushed; endpoint includes `/v1/traces`                             |
| Only traces, no logs/metrics | Configure each signal pipeline separately; unsupported signals return `501`                        |
| No conversation grouping     | Add a stable recognized conversation attribute or header                                           |
| No Findings                  | Trajectory evidence, Rule scheduling, thresholds, and review state                                 |
| Rejected request             | Content type, content encoding, body size, protobuf availability                                   |
| Accepted but missing data    | Background ingest validation errors; see [full troubleshooting](../get-started/troubleshooting.md) |

## Limitations

- OTLP/gRPC and signal-specific endpoints beyond the accepted set are not exposed.
- Protocol compatibility does not guarantee Rule coverage; normalized GenAI evidence must be present.
- A `200` acceptance response is not a read-visible guarantee; summaries materialize asynchronously.

## Further reading

- [OpenTelemetry concepts](https://opentelemetry.io/docs/concepts/)
- [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/)
