# telemetry-store

Source-agnostic telemetry SQL contracts and DuckDB-backed implementations of
`@provon/observability` telemetry store and query interfaces.

- Owns: the `TelemetryQueryExecutor` port, SQL compilation and dialects, DuckDB-specific stores, and DuckDB migrations.
- Receives a source-agnostic `TelemetryQueryExecutor` via constructor.
- MUST NOT import Node-only or Cloudflare-only APIs directly. Node DuckDB and Basin SQL executors belong to runtime entrypoints.

Do not add backward compatibility shims; this is a new boundary.

## Schema stability contract

Telemetry storage is organized into three layers with different stability guarantees. Honor these when changing the DuckDB schema or projections:

1. **Span facts — `spans.events_json` and optional `spans.raw_span_json`.**
   - `events_json` is the authoritative ordered `SpanEvent[]` in both retention modes. The optional payload omits events and internal projections; full reads assemble them from the same physical row/version.
   - Persist generic event facts, never business-derived `guardrail_hits` on spans. Validate at ingestion; do not truncate silently or fabricate empty evidence when persisted events are missing.
   - Never split span payloads into a second table. Log and metric stores retain only projected hot columns.

2. **Hot-column projections — `spans` / `logs` / `metrics`.**
   - These flatten high-frequency fields for fast querying and filtering. Keep them source-agnostic.
   - Refactor invalid projections directly; no backward-compatibility shims or special business ingestion logic.
   - Long-tail log and metric attributes are intentionally not queryable after ingestion.

3. **Derived materialization — `trace_summaries`: rebuildable.**
   - SQL rolls up scalar fields and gathers events from the exact same effective spans. Application code interprets Guardrail events using `@provon/observability/guardrails/hits` before persisting the complete summary.
   - Read models may include business fields. Guardrail semantics remain database-agnostic; the database adapter only serializes and queries derived values.
   - Conversation and user summaries remain query-time rollups, not physical tables.

4. **Raw per-record usage facts — `usage_facts`: the metering source of truth.**
   - This table holds the five meters (`gateway_requests`, `telemetry_records`, `diagnosis_runs`, `model_tokens`, `storage_byte_days`) one row per record, primary key `(project_id, id)`. `occurred_at` is the only stored business time; the UTC day used for partitioning, retention and daily rollups is derived from it (`truncate[86400000]` in Iceberg, `occurred_at - occurred_at % 86400000` in SQL). It is the raw layer; the daily/period aggregates in `@provon/metering-store` are a derived, rebuildable projection of it.
   - Writes are idempotent (`INSERT OR IGNORE`); the GROUP BY daily-totals query feeds the on-demand aggregate rebuild. Do not move per-record metering rows into the metering D1/libSQL aggregate database.
   - `metered_object_id` retains the meter-specific object identity; `recorded_at` is the metering receipt creation time, not the warehouse append time. Both are immutable across delivery retries.
   - `model_tokens` rows retain nullable `requested_model` (original caller reference) and `resolved_model` (actual provider/model) beside the exclusive token counts; other meters keep both columns NULL. Model metadata belongs to raw facts, not the daily/period quota aggregates.
   - Retention purges the table by `occurred_at` (DuckDB row ranges, Iceberg one UTC-day file per partition) like the other warehouse tables.
