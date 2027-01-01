---
description: REST reference for normalized OpenTelemetry logs and metric points — query parameters, response fields, pagination, time ranges, and errors.
updated: 2026-12-31
---

# Telemetry Read API

Returns normalized OpenTelemetry **logs** and **metric points** for a project. Use the
[Trace Read API](./traces.md) for trace, span, conversation, and observed-user views, and the
[OTLP/HTTP API](./otlp.md) to ingest traces, logs, and metrics.

Public clients call `/v1/logs` and `/v1/metrics` with an API key carrying `telemetry:read`. A
project-scoped key selects its project; an organization API key names the project with
`x-provon-project-id`. Signed-in Workbench callers may use the project-qualified forms.

| Method | Public path | Workbench path                 | Purpose            |
| ------ | ----------- | ------------------------------ | ------------------ |
| `GET`  | `/logs`     | `/projects/:projectId/logs`    | List log records   |
| `GET`  | `/metrics`  | `/projects/:projectId/metrics` | List metric points |

## Time ranges

Every request requires exactly one range form; times are Unix milliseconds.

| Form             | Example                             | Rules                                              |
| ---------------- | ----------------------------------- | -------------------------------------------------- |
| Relative         | `range=15m` · `6h` · `7d`           | `N{m\|h\|d}`, `N ≥ 1`; presets include `15m`–`90d` |
| Encoded absolute | `range=1760000000000-1760086400000` | `<startMs>-<endMs>`                                |
| Separate bounds  | `startMs=...&endMs=...`             | Both required; `startMs ≤ endMs`                   |

Missing or invalid ranges return `400`.

## List logs

```bash
curl --get "$PROVON_API_URL/logs" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  --data-urlencode "range=1h" --data-urlencode "limit=100"
```

| Param                         | Type        | Purpose                              |
| ----------------------------- | ----------- | ------------------------------------ |
| `range` / `startMs` / `endMs` | string / ms | Required time window (see above)     |
| `traceId`                     | string      | Correlate logs to one trace          |
| `eventName`                   | string      | Exact normalized event name          |
| `limit`                       | integer     | `1–500`, default `100`               |
| `cursor`                      | string      | Opaque cursor from the previous page |

The list endpoint returns the stored **hot projection** of each log record:

```json
{
  "logs": [
    {
      "trace_id": "4f3c2f...",
      "span_id": "9a41...",
      "time_ms": 1760086000000,
      "observed_time_ms": 1760086000042,
      "severity_text": "INFO",
      "body": "{\"message\":\"tool call completed\"}",
      "attributes": {},
      "resource_attributes": {},
      "scope_name": "agent-runtime",
      "event_name": "tool.result"
    }
  ],
  "pagination": { "limit": 100, "nextCursor": null }
}
```

`body` is a **truncated text preview** (at most 2,000 characters): object bodies are JSON-stringified
and plain strings are returned as-is. Long-tail log attributes are not in the queryable hot
projection, so `attributes` and `resource_attributes` are returned as empty objects even though the
ingested OTLP record carries them. `trace_id`, `span_id`, timestamps, severity, scope, and event name
are `null` when the source omitted them.

## List metrics

```bash
curl --get "$PROVON_API_URL/metrics" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  --data-urlencode "range=24h" \
  --data-urlencode "metricNames=gen_ai.client.token.usage,gen_ai.client.operation.duration"
```

| Param                         | Type        | Purpose                              |
| ----------------------------- | ----------- | ------------------------------------ |
| `range` / `startMs` / `endMs` | string / ms | Required time window                 |
| `metricNames`                 | CSV string  | Exact metric names to include        |
| `limit`                       | integer     | `1–500`, default `100`               |
| `cursor`                      | string      | Opaque cursor from the previous page |

The read API projects the hot metric columns; long-tail metric attributes and histogram buckets are
not part of the list response.

```json
{
  "metrics": [
    {
      "metric_name": "gen_ai.client.operation.duration",
      "description": "Model operation duration",
      "unit": "s",
      "type": "histogram",
      "start_time_ms": 1760085000000,
      "time_ms": 1760086000000,
      "scope_name": "agent-runtime",
      "value": null,
      "count": 24,
      "sum": 31.2,
      "min": 0.4,
      "max": 4.8
    }
  ],
  "pagination": { "limit": 100, "nextCursor": null }
}
```

| Field                           | Notes                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------- |
| `type`                          | `gauge` · `sum` · `histogram` · `exponential_histogram` · `summary`                     |
| `value`                         | Gauge/sum scalar; `null` for aggregate types                                            |
| `count` / `sum` / `min` / `max` | Aggregate columns; inapplicable fields are `null`                                       |
| `count`                         | Usually a number; values beyond safe integer precision are returned as a decimal string |
| `start_time_ms` / `time_ms`     | Metric start and point timestamp; `start_time_ms` may be `null`                         |

## Pagination

Both endpoints return `pagination.nextCursor` and walk results forward in ascending telemetry time
order (`time_ms`, then id/metric name). Pass the cursor unchanged:

```bash
curl --get "$PROVON_API_URL/logs" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  --data-urlencode "range=24h" --data-urlencode "cursor=$NEXT_CURSOR"
```

Cursors are opaque and their encoding can change independently of record fields.

## Read consistency

OTLP ingestion is asynchronous: a successful `POST /v1/logs` or `POST /v1/metrics` means the payload
was accepted, not immediately queryable.

1. Keep the original signal timestamp inside the requested range.
2. Poll with bounded backoff.
3. Narrow with `traceId`, `eventName`, or `metricNames` where possible.
4. Stop retrying on authentication or validation errors.

## Errors

| Status | Meaning                                                               |
| ------ | --------------------------------------------------------------------- |
| `400`  | Missing/invalid time range, `startMs > endMs`, or malformed cursor    |
| `401`  | Missing or invalid API key                                            |
| `403`  | Key lacks `telemetry:read`, or organization key has no project target |
| `500`  | Query or storage failure                                              |

Authentication failures use the common structured API error; some validation failures return a
compact `{ "error": "..." }` body. Use the HTTP status as the primary control signal.

## Related

- [Trace Read API](./traces.md) · [OTLP/HTTP API](./otlp.md)
- [Tracing attribute reference](./tracing-attributes.md) · [API overview](./index.md)
