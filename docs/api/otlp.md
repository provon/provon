---
description: OTLP/HTTP ingest contract for traces, logs, and metrics — endpoints, encodings, auth, size limits, asynchronous acceptance, error codes, retries, and idempotency.
updated: 2026-12-31
---

# OTLP/HTTP API

Provon accepts OpenTelemetry traces, logs, and metrics over **OTLP/HTTP**. The request path
authenticates and stages the payload; a background worker decodes and normalizes records. For SDK
and Collector setup start with [OpenTelemetry setup](../tracing/opentelemetry.md); normalized fields
are listed in the [attribute reference](./tracing-attributes.md).

| Signal  | Method | Path          |
| ------- | ------ | ------------- |
| Traces  | `POST` | `/v1/traces`  |
| Logs    | `POST` | `/v1/logs`    |
| Metrics | `POST` | `/v1/metrics` |

Managed URL: `https://<your-provon-otel-origin>/v1/<signal>` (the OTEL origin already includes
`/v1`). Local Node runtime: `http://127.0.0.1:3000/v1/<signal>`, same origin as the control API.
OTLP/gRPC is not exposed.

```mermaid
sequenceDiagram
  participant E as Exporter / Collector
  participant R as OTLP route
  participant B as Staging blob store
  participant Q as Ingest queue
  participant W as Background worker
  E->>R: POST OTLP payload (auth, encoding)
  R->>R: Validate auth, signal, content type, size
  R->>B: Store decoded payload
  R->>Q: Enqueue ingest job
  R-->>E: 200 { partialSuccess, queued, jobId }
  Q->>W: Decode and validate records
  W->>W: Normalize and write telemetry
```

## Authentication and endpoint configuration

Send an API key with `telemetry:ingest` as a Bearer token. A project-scoped key selects its own
project. An organization API key requires an explicit project target through the
`x-provon-project-id` header (the header is read on the OTLP signal routes); without it the
request is rejected. Never choose a tenant with `organization_id`/`project_id` telemetry attributes.
Provider keys and browser sessions are not OTLP credentials.

<Tabs group="otlp-config">

<Tab label="SDK environment variables">

```bash
export PROVON_OTEL_URL="https://<your-provon-otel-origin>/v1"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $PROVON_API_KEY"
# Organization API keys also name the target project:
# export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $PROVON_API_KEY,x-provon-project-id=$PROVON_PROJECT_ID"
# Signal-specific endpoint — $PROVON_OTEL_URL already includes /v1:
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="$PROVON_OTEL_URL/traces"
```

Prefer signal-specific exporter variables so an SDK does not append a second `/v1`.

</Tab>

<Tab label="OpenTelemetry Collector">

```yaml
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

</Tab>

</Tabs>

## Encodings and signals

| Property           | Supported values                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| Protocol           | OTLP over HTTP (no gRPC)                                                                          |
| Body encoding      | OTLP protobuf or OTLP JSON standard envelope (`resourceSpans`, `resourceLogs`, `resourceMetrics`) |
| `Content-Type`     | `application/x-protobuf` or `application/json`                                                    |
| `Content-Encoding` | `identity` · `gzip` · `deflate`                                                                   |
| Response body      | JSON                                                                                              |

The JSON body must be the standard OTLP JSON envelope — not Provon's normalized internal span JSON.

> [!NOTE]
> Protobuf decoding and each signal must be enabled by the deployed runtime. The standard Node and
> Cloudflare assemblies provide decoders and enable configured signals; the product default enables
> **traces only**. A `POST /v1/logs` or `/v1/metrics` on a runtime without that signal returns
> `501 OTLP_SIGNAL_NOT_ENABLED`.

## Request size

The default maximum **decoded** request body is 10 MiB:

```text
PROVON_OTLP_MAX_BYTES=10485760
```

The limit is enforced after `gzip`/`deflate` decompression, so a small compressed request can still
receive `413` when decoded too large. `Content-Length` above the limit is rejected immediately; the
streaming decoder also aborts mid-body. Keep exporter batches well below the limit — smaller bounded
batches reduce retry cost, queue pressure, and blast radius of a malformed request.

## Success response

`200` is returned only after both durable staging and queue acceptance succeed:

```json
{
  "partialSuccess": {},
  "queued": true,
  "jobId": "ing_..."
}
```

`200` is an **asynchronous acceptance result**, not proof that records parsed, normalized, reached
telemetry storage, or materialized a trace summary. Authentication, signal availability, content
type/encoding, and decoded size are validated synchronously; envelope decoding and record-level
validation happen in the background. A syntactically malformed OTLP body can therefore be queued and
fail during ingest. Verify delivery by finding the trace/log/metric in the same project; do not use
the presence of `jobId` as a read-ready signal.

## Errors

Errors use the common envelope `{ "error": { "code", "message", "details" } }` (authentication
errors may use the same shape). Use the HTTP status as the primary retry decision.

| Status        | Code                         | Meaning                                                                                    | Client action                           |
| ------------- | ---------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------- |
| `401` / `403` | `UNAUTHORIZED` / `FORBIDDEN` | Invalid key, missing `telemetry:ingest`, or organization key missing `x-provon-project-id` | Fix credentials; do not retry unchanged |
| `402`         | `INGESTION_SUSPENDED`        | Project ingestion is suspended                                                             | Resolve the suspension                  |
| `413`         | `PAYLOAD_TOO_LARGE`          | Declared or decoded body exceeds the limit                                                 | Reduce batch size                       |
| `422`         | `VALIDATION_FAILED`          | Unsupported content type/encoding, or protobuf not configured                              | Fix exporter/runtime configuration      |
| `501`         | `OTLP_SIGNAL_NOT_ENABLED`    | This runtime does not accept the signal                                                    | Enable the signal or stop sending it    |
| `503`         | `OTLP_STAGING_UNAVAILABLE`   | Durable staging temporarily unavailable                                                    | Retry with backoff                      |
| `503`         | `INGEST_QUEUE_BACKPRESSURE`  | Queue admission saturated (`details.pendingJobs` / `maxPendingJobs`)                       | Honor `Retry-After` and back off        |

## Retry and idempotency

- Retry network failures and `503` with bounded exponential backoff; honor `Retry-After` (seconds).
- Do not retry `200`, or `401`/`402`/`403`/`413`/`422`/`501` without changing configuration or the
  request.
- Each staged payload is hashed; the idempotency key is `projectId:signal:payloadHash`. Preserve
  stable trace/span IDs when an exporter retries an uncertain delivery. Replay handling does not
  make delivery globally exactly-once; query and summary paths tolerate append-oriented ingestion
  through stable telemetry identities.

## Partial and invalid records

Background ingest can accept valid records from an envelope while rejecting invalid ones; the
synchronous response cannot report record-level failures because parsing happens after acceptance.

During integration:

1. Send a small known-good trace first.
2. Verify the exact trace ID in Workbench or the [Trace API](./traces.md).
3. Inspect background ingest logs when `200` requests never become visible.
4. Test invalid credentials, oversized payloads, and queue backpressure separately.

For production monitor staging, queue, dead-letter, and summary-materialization failures. An HTTP
success metric alone is not an end-to-end ingest health metric.

## Security

- Keep API keys in server-side secret storage; never send an OTLP key from browser code.
- Redact credentials and private content before export; treat OTel baggage as exported telemetry and
  keep it bounded and non-sensitive.
- Use separate projects and keys where environment, access, or retention policy differs.
- Rotate API keys independently from model-provider credentials.

## Related

- [OpenTelemetry setup](../tracing/opentelemetry.md) · [Attribute reference](./tracing-attributes.md)
- [Trace API](./traces.md) · [Telemetry Read API](./telemetry.md)
- [Authentication](./authentication.md) · [API overview](./index.md)
