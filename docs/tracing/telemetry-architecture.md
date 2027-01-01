---
description: What enters Provon telemetry, which endpoint accepts each signal, acceptance versus readiness, size limits, retention modes, and failure semantics.
updated: 2026-12-31
---

# Telemetry architecture

The public ingestion boundaries: what can enter, what each source observes, when an accepted payload
is readable, and which size/retention choices operators control. Storage internals stay with
maintainers and the [self-hosting docs](../self-hosting/index.md).

## Evidence flow

```mermaid
flowchart LR
  subgraph src["Sources"]
    A["OTLP SDKs / Collectors"]
    B["Agent hooks"]
    C["CLI transcript sync"]
  end
  A --> I["Intake · /v1/traces, /logs, /metrics"]
  B --> I
  C --> I
  I --> S["Staging + queue"] --> N["Normalize + project"] --> D["Trace store"]
  D --> SUM["Summaries"]
  SUM --> M["Memory extraction"]
```

Settled conversations feed [Memory](../memory/index.md); memories are reviewed and injected via
[memory injection](../memory/injection.md). [Guides](../guides/index.md) deliver organization
standards to the agent as context/skills; Provon does not collect results, and conversation traces
are not guide evidence.

## Two boundaries, different evidence

| Boundary                    | Observes                                               | Does not observe                                       | Prerequisites                                     |
| --------------------------- | ------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------- |
| OTLP/HTTP exporter          | Spans, logs, metrics with recognized attributes        | Guardrail decisions; provider details unless recorded  | `telemetry:ingest`; OTLP/HTTP target              |
| CLI hooks / transcript sync | Messages, tool calls, results, usage, session identity | Provider bodies beyond the transcript; guardrail facts | Authenticated CLI; transcript files or live hooks |

Both converge on project-attributed traces, but a transcript span cannot claim a guard fired on a
model call, and OTLP-only cannot show an unemitted tool step. Combining sources is additive — gaps
stay empty.

## Endpoints and encodings

| Endpoint           | Signal  | Notes                                               |
| ------------------ | ------- | --------------------------------------------------- |
| `POST /v1/traces`  | Traces  | Primary signal for Workbench, Tasks, Rules          |
| `POST /v1/logs`    | Logs    | Optional; Read API only; does not enrich trajectory |
| `POST /v1/metrics` | Metrics | Optional; aggregate usage/activity                  |

Send a project-scoped API key, or an organization API key plus `x-provon-project-id`, so each
record is attributed to its project. Unsupported on a runtime → `501 OTLP_SIGNAL_NOT_ENABLED`.
OTLP/gRPC is not exposed; encodings `identity`, `gzip`, `deflate`; JSON or protobuf payloads.

## Accepted ≠ readable

| Stage     | Meaning                                                            | Evidence                        |
| --------- | ------------------------------------------------------------------ | ------------------------------- |
| Accepted  | Decoded, authorized, staged, queued; `200 { queued: true, jobId }` | Not queryable                   |
| Processed | Normalized, projected, indexed; summaries refreshed                | Records in traces/conversations |
| Readable  | Summary-backed list/search/detail return the record                | Verified in Workbench/CLI       |

A `200` never means "visible now". Missing records? Use the
[OTel troubleshooting](./opentelemetry.md#troubleshooting) and the
[no-trace checklist](../get-started/troubleshooting.md#otlp-succeeds-but-no-trace-appears).

| Code                              | Meaning                                       | Producer action                     |
| --------------------------------- | --------------------------------------------- | ----------------------------------- |
| `200`                             | Staged and queued                             | Do not resend                       |
| `401` / `403`                     | Invalid key / missing `telemetry:ingest`      | Fix credentials; no unchanged retry |
| `402` `INGESTION_SUSPENDED`       | Project suspended                             | Resolve suspension                  |
| `413` `PAYLOAD_TOO_LARGE`         | Encoded declaration/decoded stream over limit | Reduce batch size                   |
| `422` `VALIDATION_FAILED`         | Unsupported content type/encoding/protobuf    | Fix exporter config                 |
| `501` `OTLP_SIGNAL_NOT_ENABLED`   | Signal not accepted                           | Enable or stop sending              |
| `503` `OTLP_STAGING_UNAVAILABLE`  | Staging temporarily unavailable               | Exponential backoff                 |
| `503` `INGEST_QUEUE_BACKPRESSURE` | Queue saturated                               | Honor `Retry-After`                 |

Delivery is at-least-once; deduplication by stable identity (payload hash for OTLP; source/session
ids for transcripts) makes safe retries duplicate-free.

## Size boundaries

| Bound                         | Default                                        | Notes                                            |
| ----------------------------- | ---------------------------------------------- | ------------------------------------------------ |
| Decoded OTLP body             | 10 MiB                                         | After decompression; small compressed can exceed |
| CLI OTLP upload chunk         | 8 MiB                                          | Hook transcript chunk target                     |
| Transcript string budget      | 32,000 chars; 1,000 (`none`); 256,000 (`full`) | Applied by CLI projection                        |
| Spans / events per trace read | 10,000 each                                    | Over budget → explicit error                     |
| Bytes per trace read          | 16 MiB                                         | Same rule                                        |
| Candidate traces per summary  | 10,000 rows / 16 MiB                           | Same rule                                        |

## Retention: two independent decisions

| Decision          | Question                             | Control                                                                             |
| ----------------- | ------------------------------------ | ----------------------------------------------------------------------------------- |
| Payload retention | Raw bodies or projected fields only? | `PROVON_TELEMETRY_PAYLOAD_RETENTION=all` (default) / `projected-only` — Worker only |
| Data retention    | How long rows stay queryable?        | Plan + deployment config; expire by UTC `event_date`                                |

- Worker `all` keeps projected fields plus raw evidence; unset defaults `all`; invalid value fails
  startup. `projected-only` keeps list/search/summary/dashboard/usage fields, not bodies, and cannot
  be upgraded after intake. Node has no toggle — it retains raw bodies under its retention policy.
- Staged uploads are removed after success or permanent failure. Test Rules against the mode:
  projected-only can drop the exact tool result a Rule needs.

## Read contract and failure semantics

- Trace list/search default to the last **24 hours**; logs/metrics need an explicit range or
  `startMs`/`endMs`. Lists are keyset-paginated (cursors, not offsets). Conversation/user views
  derive from summaries at query time; a missing summary yields an empty read model, not a raw scan.
  Read routes require `telemetry:read` — [Trace API](../api/traces.md) · [Telemetry API](../api/telemetry.md).
- Retry only `503` with backoff/`Retry-After`; never retry auth/validation codes unchanged. One bad
  record/job doesn't block the batch. Transcript sync skips unchanged files by hash and reuses ids;
  missing evidence never counts as a hit.

## Limitations

This page states user-visible boundaries; storage/queue bindings belong to self-hosting docs. Read
budgets are safety limits, not a reason to keep one long session as one trace — keep turns bounded per
the [trace model](./trace-model.md).

## Next

<CardGrid columns="3">
  <Card title="OpenTelemetry" icon="route" href="./opentelemetry.md" desc="SDKs and Collector."/>
  <Card title="Production" icon="server" href="./production.md" desc="Sampling, batching, retention."/>
  <Card title="OTLP API" icon="book-marked" href="../api/otlp.md" desc="Wire contract and retry."/>
</CardGrid>
