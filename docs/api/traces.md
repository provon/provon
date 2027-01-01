---
description: REST reference for trace, conversation, and observed-user reads — search, trace overview, spans, attachments, trajectory content, pagination, limits, and errors.
updated: 2026-12-31
---

# Trace Read API

Project-attributed reads over normalized traces, conversations, and observed users. Writes use the
[OTLP/HTTP API](./otlp.md); reads share the `/v1/traces` prefix but use `GET`:

```text
POST /v1/traces  → ingest OTLP
GET  /v1/traces  → query trace summaries
```

All public routes authenticate with an API key carrying `telemetry:read`. A project-scoped key
selects its project; an organization API key must name the project target with
`x-provon-project-id` (or use the project-qualified path). Callers cannot override the project with
a query parameter. Signed-in Workbench callers use the project-qualified twin of every path
(`/v1/projects/:projectId/...`).

```bash
export PROVON_API_URL="https://<your-provon-api-origin>/v1"   # local: http://127.0.0.1:3000/v1
export PROVON_API_KEY="your_api_key"
```

## Route map

| Method | Path                                                      | Purpose                                   |
| ------ | --------------------------------------------------------- | ----------------------------------------- |
| `GET`  | `/traces`                                                 | List/search trace summaries               |
| `GET`  | `/traces/stats`                                           | Time-bucketed trace/error counts          |
| `GET`  | `/traces/guardrail-stats`                                 | Guardrail-hit counts per plugin           |
| `GET`  | `/traces/:traceId`                                        | Trace overview + paginated span summaries |
| `GET`  | `/traces/:traceId/detail`                                 | Fused trace/conversation detail subject   |
| `GET`  | `/traces/:traceId/spans`                                  | List normalized spans                     |
| `GET`  | `/traces/:traceId/spans/:spanId`                          | Fetch one span                            |
| `GET`  | `/traces/:traceId/spans/:spanId/attachments/:contentHash` | Fetch a retained attachment               |
| `GET`  | `/conversations`                                          | List conversation summaries               |
| `GET`  | `/conversations/:conversationId/traces`                   | List traces in one conversation           |
| `GET`  | `/conversations/:conversationId/trajectory`               | Fused turn/trace/span outline             |
| `GET`  | `/conversations/:conversationId/detail`                   | Fused conversation detail subject         |
| `GET`  | `/conversations/:conversationId/spans`                    | Whole-conversation span forest            |
| `POST` | `/trajectory/content`                                     | Batch-resolve deferred step content       |
| `GET`  | `/observed-users`                                         | Aggregated observed-user list             |
| `GET`  | `/observed-users/:userId`                                 | Read one observed user                    |

Every route above also exists under `/projects/:projectId`. Organization API keys call the public
routes with an `x-provon-project-id` header or use the project-qualified paths. See
[API overview](./index.md) for the route convention and [authentication](./authentication.md) for
capabilities.

## List and search traces

```bash
curl --get "$PROVON_API_URL/traces" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  --data-urlencode "query=permission denied" \
  --data-urlencode "searchType=span-name,content" \
  --data-urlencode "level=error" --data-urlencode "range=24h" --data-urlencode "limit=20"
```

| Query param  | Rules                                                                  |
| ------------ | ---------------------------------------------------------------------- |
| `limit`      | `1–500`, default `100`                                                 |
| `cursor`     | Opaque `pagination.nextCursor` from the previous page                  |
| `query`      | Search value (trimmed)                                                 |
| `searchType` | Comma-separated fields; unknown values are ignored                     |
| `level`      | Comma-separated `ok` · `error` · `unknown` (deduped, case-insensitive) |
| `issue`      | `errors` or `guardrails`                                               |
| `filter`     | Opaque encoded filter state produced by the Workbench                  |
| `range`      | Relative range or `<startMs>-<endMs>`, default last `24h`              |

`searchType` accepts `trace-id`, `span-id`, `user-id`, `conversation-id`, `span-name`,
`operation-name`, `content`, `input`, and `output`. The same `issue` and `filter` parameters apply
to `/traces/stats`.

Response: `{ "traces": [TraceSummary, ...], "pagination": { "limit": 20, "nextCursor": null } }`.
Pass `nextCursor` unchanged; never parse or construct cursors.

<Tabs>
  <Tab label="Summary fields">
    Each summary carries root operation, timing, status, span/error counts, user and conversation
    identity, environment, type, model, provider, agent, workflow, usage, cost, and ingest
    timestamps when available.
  </Tab>
  <Tab label="Preview fields">
    `input_preview` is the trace's last user message and `output_preview` its last text-bearing
    assistant message; both anchor to the newest qualifying message so they describe the same turn.
    Tool results, tool calls, and injected context are excluded; a non-conforming payload falls back
    to its longest readable string. Either is `null` when content is absent or withheld by retention.
  </Tab>
</Tabs>

## Statistics

| Route                         | Query params                                               | Response                                                                                             |
| ----------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /traces/stats`           | `query`, `searchType`, `level`, `issue`, `filter`, `range` | Time buckets with trace and error-trace counts; bucket width chosen for ~48 buckets across the range |
| `GET /traces/guardrail-stats` | `pluginId` (CSV, ≤ 100 valid IDs), `range`                 | Guardrail-hit counts keyed by plugin ID; omit `pluginId` to aggregate every rule in the catalog      |

A malformed or out-of-range `pluginId` returns `400`.

## Trace detail

### Overview and spans

```http
GET /v1/traces/:traceId?limit=100&cursor=<nextSpanCursor>
GET /v1/traces/:traceId/spans?limit=100&cursor=<nextCursor>
GET /v1/traces/:traceId/spans/:spanId?startedAt=<epochMs>
```

| Route                                | Pagination                                                    | Notes                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /traces/:traceId`               | `limit` default `100`, max `500`; `cursor` = `nextSpanCursor` | Returns `{ summary, spanSummaries, spanLimit, nextSpanCursor, hasMoreSpans, totalSpanCount }`; `summary` is always present on success |
| `GET /traces/:traceId/spans`         | `limit` `1–500`, default `100`; opaque cursor                 | `{ spans: [...], pagination }`                                                                                                        |
| `GET /traces/:traceId/spans/:spanId` | `startedAt` optionally widens the lookup to ±1 day            | `404` when the span is absent from the project                                                                                        |

A missing trace makes `GET /traces/:traceId` return `404 TRACE_NOT_FOUND` in the common error envelope.

> [!WARNING]
> Overview, trajectory, and span-forest responses are capped at **1,000,000 serialized bytes**.
> Exceeding the cap returns `413 { error: "trace response is too large", maxBytes, sizeBytes }`;
> retry with a smaller `limit`.

Normalized spans contain core OTel fields, attributes, resource attributes, events, the observed-user
projection, and the GenAI projection. See the [Tracing attribute reference](./tracing-attributes.md).

### Fused detail subject

`GET /traces/:traceId/detail` resolves an anchor span, a bounded trajectory outline, and trajectory
pagination for the Workbench detail page.

| Param                  | Rules                                                         |
| ---------------------- | ------------------------------------------------------------- |
| `anchorSpanId`         | Span to center the outline on                                 |
| `anchorStartedAt`      | Optional epoch-millisecond hint; malformed values are ignored |
| `anchorConversationId` | Optional conversation hint                                    |
| `trajectoryLimit`      | `1–50`, default `50`                                          |

A missing anchor trace returns `404`; an anchor trace not in the conversation returns `409`.

### Attachments

```http
GET /v1/traces/:traceId/spans/:spanId/attachments/:contentHash
```

The server verifies the span belongs to the project, the span contains the requested content hash,
and the blob key belongs to that project's `trace-attachments` namespace. Images (`image/*`) and
`application/pdf` keep their safe content type; everything else is served as
`application/octet-stream` with `X-Content-Type-Options: nosniff`. Missing/invalid references return
`404`; unconfigured blob storage returns `503`.

## Conversations

| Route                               | Params                                                                                           | Behavior                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /conversations`                | `limit` `1–500` (default `100`), `cursor`, `range` (default `24h`), `search`, `userId`, `filter` | Conversation summaries                                                                                                      |
| `GET /conversations/:id/traces`     | `limit` fixed `1–50` (default `50`), `cursor`, `anchorTraceId`                                   | `cursor` and `anchorTraceId` are mutually exclusive (`400`); pagination adds `prevCursor`, `anchorIndex`, `totalTraceCount` |
| `GET /conversations/:id/trajectory` | `limit` `1–50`, `cursor`, `anchorTraceId`, `anchorSpanId`                                        | Turns, trace groups, bounded span summaries, `totalSpanCount`, `spansTruncated`                                             |
| `GET /conversations/:id/detail`     | `trajectoryLimit` `1–50`, `anchorTraceId`, `anchorSpanId`                                        | Fused subject anchored on the span's trace, the trace hint, or the newest trace; `404` when the session has no traces       |
| `GET /conversations/:id/spans`      | `traceLimit` `1–200` (default `50`), `cursor`                                                    | Span forest; returns `nextCursor` while older turns remain plus `expectedSpanCount` and `spansTruncated`                    |

`anchorTraceId` outside the conversation returns `409`; an invalid trajectory cursor returns `409`.
Trajectory and forest routes honor the same 1 MB response cap as the overview.

### Batch deferred content

```http
POST /v1/trajectory/content
```

```json
{
  "refs": [
    { "currentSpan": { "traceId": "trace_1", "spanId": "span_1" }, "previousSpan": null },
    {
      "currentSpan": { "traceId": "trace_2", "spanId": "span_2" },
      "previousSpan": { "traceId": "trace_2", "spanId": "span_0" }
    }
  ]
}
```

At most **64 refs** per request (`MAX_TRAJECTORY_CONTENT_REFS`); more, or a malformed ref, returns
`400`. The response maps each key to full step messages:

```json
{ "contents": { "trace_1:span_1": { "input_messages": [], "output_messages": [] } } }
```

## Observed users

`GET /observed-users` accepts `limit`, `cursor`, `range`, `search`, and `filter`. Results aggregate
trace, conversation, span, error, environment, model, token, and cost dimensions by observed
`user.id`. `GET /observed-users/:userId` returns `404` when no user matches. Observed users are
application users found in telemetry — not Provon workspace members.

## Time ranges

| Form     | Examples                    | Notes                                      |
| -------- | --------------------------- | ------------------------------------------ |
| Relative | `30m` · `6h` · `24h` · `7d` | `N{m\|h\|d}`, `N ≥ 1`; presets up to `90d` |
| Explicit | `<startMs>-<endMs>`         | Unix epoch milliseconds                    |

Trace, conversation, user, log, metric, and statistics list routes are time bounded and default to the
last 24 hours. `/conversations/:id/traces` is cursor/anchor bounded instead because the
conversation is already selected.

## Read consistency

OTLP acceptance and trace visibility are asynchronous:

```mermaid
sequenceDiagram
  participant C as Client
  participant I as Ingest queue
  participant N as Normalizer
  participant R as Read models
  C->>I: POST /v1/traces (accepted, jobId)
  I->>N: Queue ingest
  N->>N: Normalize and store spans
  N->>R: Maintain trace summaries
  R-->>C: GET /v1/traces sees the trace
```

A successful ingest `jobId` is not a read cursor and does not prove summary visibility. For
read-after-ingest verification, poll the known trace ID with bounded backoff.

## Errors

| Status        | Meaning                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------- |
| `400`         | Invalid cursor, mutually exclusive cursor/anchor, too many content refs, malformed `pluginId` |
| `401` / `403` | Missing/invalid key, key lacks `telemetry:read`, or organization key missing a project target |
| `404`         | Trace, span, user, or attachment not found in the project                                     |
| `409`         | Anchor trace not in conversation, or trajectory cursor not found                              |
| `413`         | Serialized overview/trajectory/forest response exceeds 1,000,000 bytes                        |
| `503`         | Attachment blob storage is not configured                                                     |

Authentication errors use the common structured envelope; some query errors return a compact
`{ "error": "..." }` body. Use the HTTP status as the primary control signal.

## Related

- [Telemetry Read API](./telemetry.md) for logs and metrics · [OTLP ingest](./otlp.md)
- [Tracing attribute reference](./tracing-attributes.md) · [Trace model](../tracing/trace-model.md)
- [Explore traces in the Workbench](../tracing/explore.md) · [API overview](./index.md)
