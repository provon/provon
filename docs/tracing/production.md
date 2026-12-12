# Production Tracing

Production tracing must preserve enough evidence for diagnosis without treating prompts, tool
results, and raw payloads as harmless logs. Make sampling, content capture, and retention explicit
deployment decisions.

## Sampling Strategy

Provon accepts the sampling decision made by the Gateway, SDK, or Collector. It does not reconstruct
dropped spans.

### Preserve Complete Conversations

Provon diagnoses ordered conversation trajectories. Independently sampling each trace can retain one
turn while dropping the earlier goal, failed tool result, or final answer.

For projects that use diagnostic Rules:

- prefer full capture while validating instrumentation;
- make one deterministic keep or drop decision per conversation;
- apply that decision to every trace in the conversation;
- preserve all spans in each sampled trace;
- keep known failures, recoveries, expensive runs, and slow runs.

A standard trace-ID ratio sampler is useful for traffic control, but separate turns usually have
different trace IDs. Use an application-level conversation decision when conversation completeness
matters.

### Head Sampling

Head sampling decides before the operation runs. It is cheap and predictable but cannot know whether
the run will fail.

For distributed traces, use a parent-based sampler so child services honor the root decision:

```ts
import { ParentBasedSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace-base';
import { NodeSDK } from '@opentelemetry/sdk-node';

const sdk = new NodeSDK({
  sampler: new ParentBasedSampler({
    root: new TraceIdRatioBasedSampler(0.2),
  }),
  // Configure the Provon OTLP/HTTP exporter and batch processor.
});
```

This retains approximately 20 percent of root traces. It does not by itself keep all traces in a
multi-trace conversation.

### Collector Tail Sampling

Tail sampling can inspect status, latency, and attributes before deciding. It is useful for keeping
errors and high-value traces while reducing healthy traffic.

Tail sampling still operates on individual OTel traces. If one conversation spans many traces,
combine it with an application-level conversation decision or accept that conversation diagnosis
will be incomplete.

### Gateway capture rules

Gateway trace capture is owned by the project's `observability.traceCapture` settings, editable in
the Models panel. New projects start in `filtered` mode with **Blocked** and **Failed** selected, so
the first trace shows a guardrail block or a failed exchange instead of storing every successful
call. Deployments do not maintain a separate project allowlist or override the selected mode. Demo
seed projects explicitly select `all`. This controls customer Gateway request traces, not
service-owned diagnostic spans or Cloudflare platform observability. Agent-hook, SDK and DSH
integrations upload their own traces and are not governed by this Gateway setting.

| Mode                 | Meaning                                                  |
| -------------------- | -------------------------------------------------------- |
| `all`                | Capture every proxied request                            |
| `filtered` (default) | Capture only requests matching at least one enabled rule |
| `off`                | Capture no request traces                                |

**Model review calls.** When a request trace is retained, model-review calls made while serving it
(the semantic checker, action-authorization, and output guardrail reviews) are attached as child
spans of that request instead of becoming standalone traces. Turn **Review** off in the trace panel
to keep the request trace without reviewer spans. Review calls with no retained source request are
not written as traces; this includes background diagnostics findings reviews, which are recorded on
the diagnostic run telemetry rather than a request trace.

Filtered rules, with their Workbench labels:

| Rule label              | Rule type                 | Match condition                                                       |
| ----------------------- | ------------------------- | --------------------------------------------------------------------- |
| Failed                  | `failed_response`         | Response status `>= 400` or an error type present                     |
| Blocked                 | `blocked_request`         | Blocking guardrail decision, or policy-blocked / usage-limit category |
| Recovered               | `recovered_request`       | Final status `< 400` but an attempt span errored                      |
| Slow                    | `duration_ms gte`         | Response latency at or above the threshold                            |
| Costly                  | `cost_usd gte`            | Recorded cost at or above the threshold                               |
| Large                   | `tokens gte`              | Recorded token usage at or above the threshold                        |
| Status codes            | `status_code`             | Exact codes or inclusive ranges (for example `4xx`, `5xx`, `429`)     |
| Provider error category | `provider_error_category` | One of the classified upstream error categories                       |

A `filtered` configuration with no rules selected falls back to the two safety defaults: failed and
blocked. `filtered` supports request-level Gateway investigation; it is not conversation-consistent
sampling and can drop the healthy or earlier turns that diagnostic Rules need.

A blocked exchange returns HTTP `409`, so its trace has an error status and the conversation counts
as a failed session. That is deliberate: the caller's request did fail. Use the Guardrails issue
filter or `GET /v1/traces/guardrail-stats` to separate policy blocks from runtime failures when
reviewing the dashboard.

## Context Propagation

Propagate W3C `traceparent` across synchronous HTTP and RPC boundaries so downstream work joins the
active trace. Use W3C baggage only for bounded, non-sensitive correlation values.

At queue and durable workflow boundaries, decide whether the consumer is a child operation in the
same bounded execution or a new independently scheduled run:

- keep the same trace only when trace context remains valid and the producer waits on that causal
  work;
- start a new trace for resumed, delayed, independently retried, or separately terminated work;
- preserve `gen_ai.conversation.id` and `gen_ai.agent.id` across the new run;
- do not set a parent span ID that belongs to another trace.

See [Multi-agent and distributed tracing](./multi-agent.md) for participant and handoff
topologies.

## Batching And Delivery

Use a batch span processor in long-running services. For short-lived commands, jobs, and serverless
invocations, flush or shut down the provider before the process exits.

An OTLP `200` response from Provon means the decoded payload was staged and the ingest job was
queued. Trace summaries become visible asynchronously.

Handle ingest responses as follows:

| Status         | Meaning                                                    | Client action                              |
| -------------- | ---------------------------------------------------------- | ------------------------------------------ |
| `200`          | Staged and queued                                          | Do not resend the same batch               |
| `401` or `403` | Invalid key or missing capability                          | Fix authentication                         |
| `402`          | Project ingest suspended                                   | Resolve the suspension                     |
| `413`          | Decoded payload too large                                  | Reduce exporter batch size                 |
| `422`          | Unsupported content type, encoding, or protobuf capability | Fix exporter configuration                 |
| `501`          | Signal is not enabled by this runtime                      | Enable it or stop exporting that signal    |
| `503`          | Staging unavailable or queue backpressure                  | Retry with backoff and honor `Retry-After` |

The default decoded OTLP request limit is 10 MiB. Runtime configuration can lower or raise it.
Prefer smaller bounded batches over requests close to the limit.

An ingest `200` is asynchronous acceptance, not record-level validation or query readiness. See the
[OTLP/HTTP API](../api/otlp.md) for the exact response, background validation boundary, and retry contract.

### Read-side budgets

Reads apply deterministic budgets so a pathological trace cannot exhaust query resources:

| Budget                                       | Limit                |
| -------------------------------------------- | -------------------- |
| Spans read into one trace view               | 10,000               |
| Events read into one trace view              | 10,000               |
| Bytes materialized for one trace read        | 16 MiB               |
| Candidate traces scanned for a summary query | 10,000 rows / 16 MiB |

Large traces are paginated or trimmed in the Workbench rather than fully streamed; design long sessions so a
single turn remains the useful unit.

## Content Capture

Prompts, responses, system instructions, tool arguments, tool results, retrieved documents, and
attachments can contain:

- credentials and access tokens;
- personal or regulated data;
- source code and proprietary documents;
- untrusted model output;
- large binary or multimodal payloads.

Redact before export whenever possible. Collector-side processors are useful for centralized
policy, but source-side redaction prevents sensitive data from entering any telemetry queue.

Do not put project API keys, provider credentials, connector tokens, or authentication headers in
span attributes, events, log bodies, or OTel baggage.

## Payload Retention

Worker deployments expose:

```text
PROVON_TELEMETRY_PAYLOAD_RETENTION=all
PROVON_TELEMETRY_PAYLOAD_RETENTION=projected-only
```

`all` retains projected query fields and raw payload evidence. `projected-only` retains projected
fields used for lists, search, summaries, dashboards, and usage queries without full raw payload
bodies.

Projected-only retention reduces exposure and storage, but it can remove the exact message, tool
result, or provider body needed for span inspection and diagnosis. Test the enabled Rules against
the chosen mode before production rollout.

Telemetry data retention and payload retention answer different questions:

- **Data retention** controls how long telemetry rows remain available.
- **Payload retention** controls whether complete raw evidence is stored.

Configure both deliberately. Deleting old projected rows does not replace source-side minimization,
and dropping raw payloads does not remove all identity or usage fields.

## Cardinality And Payload Bounds

- Keep span names low-cardinality and stable.
- Put request-specific IDs in attributes.
- Bound tool outputs and retrieved documents before export.
- Store large supported media as attachments rather than repeated inline values.
- Avoid copying the same prompt or response onto every child span.
- Use opaque user and conversation IDs.

High-cardinality values are valid evidence attributes, but poor operation names and repeated large
payloads make search, storage, and review less useful.

## Environment Isolation

Use separate Provon projects and API keys for production, staging, and development when access,
retention, or diagnostics policy differs. Also emit a stable environment attribute for filtering.

Never reuse a production project API key in local examples or client-side browser code. Rotate
project keys independently from model-provider credentials.

## Release Checklist

- One agent run or turn maps to one bounded trace.
- Conversation sampling keeps all required turns.
- Parent-child context survives service and queue boundaries.
- Every agent-owned span has an explicit participant ID.
- Exporters batch, retry, and flush correctly.
- Errors set span status and `error.type`.
- Private content is redacted before export.
- Tool and message payload sizes are bounded.
- Payload and data retention are configured.
- One known failure remains diagnosable end to end.
- One healthy run produces no false Finding.

## Limitations

- Sampling decisions happen at the source; Provon cannot reconstruct dropped spans or turns.
- Gateway filtered capture controls request evidence on the Gateway path only; SDK and transcript paths have
  their own retention settings.
- Payload retention `projected-only` cannot be upgraded back to raw bodies after intake; minimization must be
  decided before traffic.
- Acceptance `200` never guarantees record-level validation passed; validation failures surface in background
  processing and read views.
