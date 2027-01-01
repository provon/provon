---
description: REST reference for project dashboards — chart and table definitions, CRUD and defaults, query streaming, limits, and errors.
updated: 2026-12-19
---

# Dashboards API

Project dashboards are persistent, shareable views over normalized telemetry. A dashboard is a
collection of **query** widgets that run aggregations against the `spans` view and stream
results over Server-Sent Events.

All routes are project-qualified under `/v1/projects/:projectId`.

| Action                                             | API key capability | Workbench permission |
| -------------------------------------------------- | ------------------ | -------------------- |
| List, overview, get a dashboard                    | `workspace:read`   | `project:read`       |
| Create, update, delete, set default                | `workspace:write`  | `project:update`     |
| Execute widget queries (`POST /dashboard-queries`) | `telemetry:read`   | `project:data:read`  |

## Route map

| Method   | Path                       | Purpose                                            |
| -------- | -------------------------- | -------------------------------------------------- |
| `GET`    | `/dashboards`              | List dashboard summaries                           |
| `GET`    | `/dashboard-overview`      | List + default dashboard, optionally one dashboard |
| `POST`   | `/dashboards`              | Create a dashboard                                 |
| `GET`    | `/dashboards/:dashboardId` | Read one dashboard                                 |
| `PATCH`  | `/dashboards/:dashboardId` | Update name, description, or definition            |
| `DELETE` | `/dashboards/:dashboardId` | Delete a dashboard; returns the updated list       |
| `PUT`    | `/default-dashboard`       | Set the default dashboard                          |
| `POST`   | `/dashboard-queries`       | Execute widgets; SSE stream                        |

The Workbench project entry is `/projects/:slug/dashboard`.

## Widget definition

Widget-specific options live only in `config`, selected and validated by `kind`; persistence stores
common fields plus `kind` and `config`, so adding a widget type adds no database columns. A
dashboard body is `{ "widgets": WidgetDefinition[] }`, at most **24** widgets
(`maxDashboardWidgets`). Time range is never a per-widget field.

### Query widget

```json
{
  "kind": "query",
  "id": "requests",
  "title": "Gateway requests",
  "layout": { "columnSpan": 6, "rowSpan": 2 },
  "config": {
    "query": {
      "view": "spans",
      "shape": "timeseries",
      "metric": "total_traces",
      "dimensions": ["status"],
      "timeBucket": "hour",
      "filters": [],
      "limit": 100
    },
    "presentation": { "display": "line" }
  }
}
```

| Field                            | Rules                                                                                          |
| -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `config.query.view`              | `spans`                                                                                        |
| `config.query.shape`             | `single` · `timeseries` · `breakdown`                                                          |
| `config.query.metric`            | Metric key valid for the view (see [query vocabulary](#query-vocabulary))                      |
| `config.query.dimensions`        | 0–2 dimension keys; required for `breakdown`, forbidden for `single`                           |
| `config.query.timeBucket`        | `hour` · `day` · `week` · `month`; timeseries defaults to `day`                                |
| `config.query.autoTimeBucket`    | Optional `true` to select a bucket from the time range for a timeseries without a fixed bucket |
| `config.query.timeBasis`         | Optional `span_start` to aggregate by individual span timestamps                               |
| `config.query.additionalMetrics` | Up to four distinct, same-format metrics for ungrouped line, area and bar charts               |
| `config.query.filters`           | 0–20 `{ column, operator, value }` filters                                                     |
| `config.query.limit`             | Positive integer, capped at `1000`                                                             |
| `config.query.sort`              | Optional `{ field: "metric_value" · "dimension" · "time", direction: "asc" · "desc" }`         |
| `config.presentation`            | `display`, `icon`, `seriesLayout`, `goal`, `timeZone`, `distribution`                          |

Presentation rules:

- `display`: `metric` · `line` · `area` · `bar` · `horizontal_bar` · `donut` · `radial` · `table` ·
  `summary` · `list` · `distribution_trend`. Each display must match the query `shape`.
- `icon`: optional header icon `{ "url": "..." }`; HTTP(S) or root-relative only, max 2048 chars.
- `seriesLayout` (only `area`/`bar`): `overlap` · `stacked` · `normalized`. Grouped series default
  to `stacked`; ungrouped to `overlap`. Stacked/normalized series and `area`, `summary`, `donut`
  displays require additive metrics.
- `goal`: required for `radial` and rejected elsewhere: `{ "target": <positive number>, "label"?: string }`.
- `timeZone`: optional `UTC` for time series labels. The default uses local time.
- `distribution`: optional `shareTitle`, `trendTitle`, `totalLabel`, and `remainderLabel` for
  `distribution_trend`. This display requires an additive metric and one low- or medium-cardinality
  dimension. It ranks up to five groups by value, shows their shares and trend, and combines the
  remaining groups. Its navigator zooms within the loaded trend.
- Retired `config.visual` and `presentation.kind` are rejected; no compatibility conversion.

### Overview examples

- **Spend by agent** uses **Distribution & Trend**, the `total_cost` metric, and the `service` dimension.
- **Token usage** uses a stacked **Bar Chart** with `model_input_tokens` and `model_output_tokens`.

Both examples use span start times, automatic buckets, and UTC labels.

### Query vocabulary

<Accordion>
  <AccordionItem label="spans view — metrics">
    `total_traces`, `total_spans`, `error_count`, `error_rate`, `avg_latency`, `p50_latency`,
    `p95_latency`, `p99_latency`, `unique_users`, `unique_agents`, `total_conversations`,
    `failed_conversations`, `total_tokens`, `input_tokens`, `output_tokens`,
    `model_input_tokens`, `model_output_tokens`, `total_cost`,
    `llm_span_count`, `tool_span_count`.
  </AccordionItem>
  <AccordionItem label="spans view — dashboard dimensions (11)">
    `model`, `environment`, `user`, `agent`, `service`, `status`, `trace_name`, `provider`, `workflow`,
    `tool`, `conversation`. Additional filter columns (service, span type, request/response model,
    error type, pricing source, timestamps, and more) are available in the view metadata.
  </AccordionItem>
</Accordion>

## CRUD

```bash
BASE="$PROVON_API_URL/projects/$PROJECT_ID"
# List / overview (?dashboardId=<id> narrows overview)
curl "$BASE/dashboards" -H "Authorization: Bearer $PROVON_API_KEY"
curl "$BASE/dashboard-overview" -H "Authorization: Bearer $PROVON_API_KEY"
# Create (201)
curl -X POST "$BASE/dashboards" -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "name": "Gateway health", "description": "Request volume, errors, and latency",
        "definition": { "widgets": [ ... ] } }'
# Get / update / delete
curl "$BASE/dashboards/$DASHBOARD_ID" -H "Authorization: Bearer $PROVON_API_KEY"
curl -X PATCH "$BASE/dashboards/$DASHBOARD_ID" -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" -d '{"name": "Updated name", "definition": {"widgets": [ ... ]}}'
curl -X DELETE "$BASE/dashboards/$DASHBOARD_ID" -H "Authorization: Bearer $PROVON_API_KEY"
# Set default
curl -X PUT "$BASE/default-dashboard" -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" -d '{"dashboardId": "<dashboard-id>"}'
```

Create accepts optional `sourceDashboardId` (copy from an existing dashboard) and `setDefault`.
`dashboardId` must be a non-empty string (`400 INVALID_DASHBOARD_ID`). Missing dashboards return
`404 DASHBOARD_NOT_FOUND`; definition validation failures return `400 INVALID_DASHBOARD` (or
`INVALID_DASHBOARD_DEFINITION` on the streaming route). The default dashboard is shown first; the
default route responds with the updated dashboard list.

## Execute widget queries

```bash
curl -N -X POST "$PROVON_API_URL/projects/$PROJECT_ID/dashboard-queries" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -d '{ "range": "24h", "widgets": [ ... ] }'
```

Body: `{ "range": "<range>", "widgets": WidgetDefinition[] }`; `range` uses the relative, preset,
or `<startMs>-<endMs>` forms in [Trace Read API · Time ranges](./traces.md#time-ranges). The
response is `text/event-stream` with `Cache-Control: no-cache` and `Connection: keep-alive`.

```mermaid
sequenceDiagram
  participant C as Client
  participant Q as Query service
  C->>Q: POST /dashboard-queries (widgets)
  Q-->>C: event: init (totalWidgets, maxConcurrency)
  loop Each widget (bounded concurrency)
    Q-->>C: event: progress
    Q-->>C: event: widget_data (rows or error)
  end
  Q-->>C: event: complete
```

At most 24 widgets per request (`400 DASHBOARD_WIDGET_LIMIT_EXCEEDED`); the service runs their
queries with bounded concurrency (default `maxConcurrency = 3` unless the service declares capacity).
Each widget counts once toward progress, including displays that need paired queries. Cancelling
the HTTP request aborts in-flight queries.

### Stream events

| Event         | Data fields                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init`        | `totalWidgets`, `maxConcurrency`                                                                                                                        |
| `progress`    | `completedWidgets`, `totalWidgets`, `index`, `widgetId`, `percent`, `durationMs`                                                                        |
| `widget_data` | `widgetId`, `status`, `rows`, `durationMs`, optional `secondaryRows` (paired displays), `timeBucket` (timeseries), `trend` (success), `error` (failure) |
| `complete`    | `success`, `durationMs`, `completedWidgets`                                                                                                             |
| `error`       | `message`                                                                                                                                               |

```text
event: init
data: {"totalWidgets":2,"maxConcurrency":3}

event: progress
data: {"completedWidgets":1,"totalWidgets":2,"index":0,"widgetId":"requests","percent":50,"durationMs":120}

event: widget_data
data: {"widgetId":"requests","status":"success","rows":[...],"trend":null,"durationMs":120}

event: complete
data: {"success":true,"durationMs":165,"completedWidgets":2}
```

Read events until the stream closes and treat `error` events as failures. `trend` carries
`currentValue`, `priorValue`, `absoluteDelta`, `percentDelta`, `direction` (`up`/`down`/`flat`),
and `isGood`.

## Errors and limitations

| Status        | Code                              | When                                                |
| ------------- | --------------------------------- | --------------------------------------------------- |
| `400`         | `INVALID_JSON`                    | Request body is not valid JSON / not an object      |
| `400`         | `INVALID_DASHBOARD`               | Create/update/delete validation failure             |
| `400`         | `INVALID_DASHBOARD_DEFINITION`    | Widgets missing or invalid on the stream route      |
| `400`         | `INVALID_DASHBOARD_ID`            | Empty default dashboard id                          |
| `400`         | `DASHBOARD_WIDGET_LIMIT_EXCEEDED` | More than 24 widgets                                |
| `401` / `403` | common envelope                   | Missing credential or lacking capability/permission |
| `404`         | `DASHBOARD_NOT_FOUND`             | Dashboard does not exist                            |

- Definitions are project-scoped; sharing across projects requires copying the definition.
- Widget query syntax is validated by the telemetry backend and may differ slightly between DuckDB
  and Cloudflare Basin SQL deployments.
- The API does not render charts; it returns `rows` and `trend` for the Workbench to visualize.

## Related

- [Trace Read API](./traces.md) · [Telemetry Read API](./telemetry.md) · [API overview](./index.md)
- [Explore traces](../tracing/explore.md) · [Guides API](./guides.md)
