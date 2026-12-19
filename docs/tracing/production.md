---
description: Run tracing under real traffic — conversation-safe sampling, batching and retry, capture modes, payload retention, privacy bounds, and read budgets.
updated: 2026-12-19
---

# Production tracing

Keep enough evidence to diagnose without treating prompts and tool results as harmless logs.
Sampling, content capture, and retention are explicit deployment decisions; Provon **accepts** the
source sampling decision and cannot reconstruct dropped spans.

```mermaid
flowchart LR
  A["Spans"] --> R["Redact + bound"] --> S["Conversation sampler"]
  S --> B["Batch processor"] -->|"OTLP/HTTP"| I["Staging + queue"]
  I --> V["Validate/project"] --> D["Store + summaries"]
```

## Sampling

### Keep whole conversations, not random traces

Diagnosis reads ordered conversation trajectories. Independent per-trace sampling can retain one
turn while dropping the earlier goal, failed tool result, or final answer. For projects using
diagnostic Rules:

- prefer full capture while validating instrumentation;
- make one deterministic keep/drop decision per conversation and apply it to **every** trace;
- preserve all spans in each sampled trace;
- always keep known failures, recoveries, expensive runs, and slow runs.

A trace-ID ratio sampler is fine for traffic control, but separate turns have different trace IDs —
use an application-level conversation decision when completeness matters.

### Model request capture rules

Model request retention is composed from two owned settings slices:

- **Global scope and diagnostic signals** live in `observability.traceCapture` — the master `mode`
  plus generic diagnostic filters (recovery, latency, cost, tokens, status, error category), updated
  through `POST /v1/projects/:projectId/gateway/observability`.
- **Per-rule hits** always stay in the retained request/conversation trace; every enabled Guardrail or
  diagnostic Rule additionally publishes confirmed hits as Findings. Rules are configured in Workbench
  **Rules** and saved through `PATCH /v1/projects/:projectId/rules/:ruleId`. Supporting-evidence
  toggles (`guardrails.evidenceCapture.includeFailed` / `includeModelReviews`) are family settings
  saved via `PUT /v1/projects/:projectId/rules/family-settings/guardrails` (the compatible
  `PUT /v1/projects/:projectId/gateway/guardrails` profile endpoint writes the same store).

The API resolver projects both slices into one decision; the master mode is the single global switch.
There is no separate allowlist; demo seed projects explicitly select `all`. This controls model
request traces, not service-owned diagnostic spans or Cloudflare platform observability. Hook/SDK/DSH
integrations upload their own traces (the gateway retention gate does not drop them), but per-rule
recording is evaluated server-side after materialization.

### Choose a sampler

<Tabs group="sampling">

<Tab label="Head sampling (SDK)">

Decides before the run; cheap and predictable, but cannot know it will fail. Use a parent-based
sampler so children honor the root decision:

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

Retains ~20% of root traces; it does not keep every trace in a multi-trace conversation.

</Tab>

<Tab label="Collector tail sampling">

Tail sampling inspects status, latency, and attributes before deciding — useful to keep errors and
high-value traces while shedding healthy traffic. It still operates on individual OTel traces; for
multi-trace conversations combine it with an application-level conversation decision or accept
incomplete diagnosis.

</Tab>

<Tab label="Model-path modes">

| Mode                 | Meaning                                                                             |
| -------------------- | ----------------------------------------------------------------------------------- |
| `all`                | Capture every model request                                                         |
| `filtered` (default) | Capture only requests matching a diagnostic filter **or** an enabled guardrail Rule |
| `off`                | Capture no request traces; stops both slices                                        |

In `filtered`, a request is retained when it matches a diagnostic filter or an enabled guardrail
Rule. With neither filter nor Rule firing, nothing is retained; `filtered` is request-level
investigation, not conversation-consistent sampling and can drop healthy/earlier turns.

</Tab>

</Tabs>

### What `filtered` keeps

- **Per-rule hits always stay and publish Findings.** Guardrail Rules emit a deterministic
  `safety-policy-block` Finding from the structured `provon.guard.match` event after materialization,
  tagged `metadata.source = "guardrail-rule"` with rule id, action, evidence location — for every
  decision (`block`, `ask`, `audit`, `transform`), entry-point agnostic (gateway/hook/SDK/DSH emit the
  same events). The runtime projects enabled rule ids into a `decision_rule` filter matched against
  `provon.guard.plugin.id`.
- **Diagnostic Rules** publish reviewed detections; the analysis run is itself trace telemetry.
  Candidates on traces already owned by a guardrail Rule are suppressed to avoid double reporting.
- **Supporting flags** (defaults on, endpoints above): `includeFailed` keeps failed exchanges
  (`>= 400` or upstream error); `includeModelReviews` attaches semantic-checker, action-authorization,
  and output-guardrail reviews as child spans of the retained request. Both project at runtime into a
  `failed_response` filter and the review-span switch, not the stored slice. Set
  `includeModelReviews: false` to omit reviewers; reviews with no retained source request aren't
  written as traces (background diagnostics reviews live on diagnostic-run telemetry).

### Generic diagnostic filters

| Label                   | Rule type                 | Match condition                                       |
| ----------------------- | ------------------------- | ----------------------------------------------------- |
| Recovered               | `recovered_request`       | Final status `< 400` but an attempt span errored      |
| Slow                    | `duration_ms gte`         | Latency at/above threshold                            |
| Costly                  | `cost_usd gte`            | Cost at/above threshold                               |
| Large                   | `tokens gte`              | Token usage at/above threshold                        |
| Status codes            | `status_code`             | Exact codes or inclusive ranges (`4xx`, `5xx`, `429`) |
| Provider error category | `provider_error_category` | Classified upstream error category                    |

A `filtered` config with no filters adds no diagnostic signal; enabled guardrail Rules still retain
their hits. With neither filter nor Rule firing, nothing is retained. `filtered` is request-level
investigation, not conversation-consistent sampling.

> [!NOTE]
> A blocked exchange returns HTTP `409`, so its trace has error status and counts as a failed session
> — deliberate, since the caller's request did fail. Use the Guardrails issue filter or
> `GET /v1/traces/guardrail-stats` to separate policy blocks from runtime failures.

## Context propagation

Propagate W3C `traceparent` across synchronous HTTP/RPC boundaries; use baggage only for bounded,
non-sensitive values. At queues and durable workflows, keep one trace only when context stays valid
and the producer waits on the work; otherwise start a new trace for resumed/delayed/retried/separately
terminated work and carry `gen_ai.conversation.id` and `gen_ai.agent.id`. Never set a parent span id
from another trace. Patterns: [Multi-agent](./multi-agent.md).

## Batching and delivery

Use a batch span processor in long-running services; in short-lived commands, jobs, and serverless
invocations, flush or shut down the provider before exit. An OTLP `200` means the decoded payload was
staged and the ingest job queued — summaries appear asynchronously.

| Status        | Meaning                                                    | Client action                           |
| ------------- | ---------------------------------------------------------- | --------------------------------------- |
| `200`         | Staged and queued                                          | Do not resend the same batch            |
| `401` / `403` | Invalid key or missing capability                          | Fix authentication                      |
| `402`         | Project ingest suspended                                   | Resolve suspension                      |
| `413`         | Decoded payload too large                                  | Reduce exporter batch size              |
| `422`         | Unsupported content type, encoding, or protobuf capability | Fix exporter config                     |
| `501`         | Signal not enabled by this runtime                         | Enable it or stop exporting             |
| `503`         | Staging unavailable / queue backpressure                   | Retry with backoff; honor `Retry-After` |

Default decoded limit is **10 MiB** (`PROVON_OTLP_MAX_BYTES=10485760`); prefer smaller bounded
batches. Full contract: [OTLP/HTTP API](../api/otlp.md).

### Read-side budgets

| Budget                             | Limit                |
| ---------------------------------- | -------------------- |
| Spans per trace view               | 10,000               |
| Events per trace view              | 10,000               |
| Bytes materialized per trace read  | 16 MiB               |
| Candidate traces per summary query | 10,000 rows / 16 MiB |

Large traces are paginated or trimmed rather than fully streamed; design sessions so one turn is the
useful unit.

## Content capture and retention

Prompts, responses, system instructions, tool I/O, documents, and attachments can hold
credentials, regulated data, source code, untrusted output, and binaries. Redact **before export**
(Collector processors centralize policy; source-side keeps data out of every queue). Never put keys,
credentials, tokens, or auth headers in attributes, events, logs, or baggage.

Worker deployments expose payload retention:

```text
PROVON_TELEMETRY_PAYLOAD_RETENTION=all
PROVON_TELEMETRY_PAYLOAD_RETENTION=projected-only
```

| Mode                                     | Retains                                                | Trade-off                                                         |
| ---------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------- |
| `all` (default; unset defaults to `all`) | Projected query fields **and** raw payload evidence    | Full diagnosis and inspection                                     |
| `projected-only`                         | Fields for lists, search, summaries, dashboards, usage | Loses exact messages/tool results/bodies; cannot be upgraded back |

An invalid value fails startup. Node deployments keep raw bodies with no `projected-only` toggle
regardless of the variable. Data retention (how long rows stay queryable, expired by UTC
`event_date` per plan/config) and payload retention (whether raw bodies exist) are independent —
configure both deliberately; deleting old rows doesn't replace source minimization. Test enabled
Rules against the chosen mode before rollout.

## Cardinality and isolation

Keep span names low-cardinality/stable and request ids in attributes; bound tool outputs/documents;
store large media as attachments; don't copy prompts/responses onto every child; use opaque ids.
Separate projects and keys per environment and emit a stable environment attribute; never reuse a
production key in examples or browser code; rotate project keys independently of provider keys.

## Release checklist

- [ ] One run/turn maps to one bounded trace; conversation sampling keeps required turns.
- [ ] Context survives service and queue boundaries; every agent span has a participant id.
- [ ] Exporters batch, retry with `Retry-After`, and flush on exit.
- [ ] Errors set status + `error.type`; private content redacted; payload sizes bounded.
- [ ] Payload and data retention configured; one known failure stays diagnosable end to end.
- [ ] One healthy run produces no false Finding.

## Limitations

- Sampling is decided at the source; Provon cannot reconstruct dropped spans or turns.
- Filtered model-request capture controls the model path only; SDK and transcript paths have their own
  retention settings.
- `projected-only` cannot be restored to raw bodies after intake.
- `200` never guarantees record-level validation; failures surface in background processing and reads.

## Next

<CardGrid columns="3">
  <Card title="Telemetry architecture" icon="server" href="./telemetry-architecture.md" desc="Endpoints, boundaries, size limits, readiness stages."/>
  <Card title="OpenTelemetry setup" icon="route" href="./opentelemetry.md" desc="SDK and Collector configuration."/>
  <Card title="Troubleshooting" icon="stethoscope" href="../get-started/troubleshooting.md" desc="Status codes, missing traces, weak diagnosis."/>
</CardGrid>
