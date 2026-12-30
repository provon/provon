# Observability Core

This directory owns deployment-agnostic observability contracts and query logic.

## Observability View Boundaries

- `views/spans.ts` and other `views/*.ts` files own UI-safe observability view semantics: user-facing metric/dimension/filter metadata, field cardinality, facet flags, and drilldown hints.
- `views/definition.ts` owns the minimal UI-safe view declaration contract consumed by dashboard schemas and observability view metadata.
- `views/metadata.ts` owns richer authoring metadata and projection helpers that strip non-dashboard fields before exposing dashboard-safe declarations.
- `views/registry.ts` owns the UI-safe projection consumed by the first-class dashboard domain and browser packages.
- Dashboard definitions, metadata, validation, chart time-buckets, default dashboard templates, and dashboard query service interfaces live under `@provon/observability/dashboards/*`. Observability owns both dashboard-safe definitions and view metadata consumed by dashboard queries.
- General telemetry query time-window primitives — relative/custom range parsing, preset options, the default range, range resolution, and retention-duration clamping — are dashboard-agnostic and live at the top-level `@provon/observability/time-range` subpath. Only chart-specific bucketing (`timeBucketOptions`, `DASHBOARD_BUCKET_MS`) stays under `dashboards/`.
- **SQL compilation, database-side time-bucket filling, query execution, and physical column bindings** are database-specific and live squarely inside `@provon/telemetry-store` (e.g., dashboard query view modules). This keeps `@provon/observability` browser-safe and database-agnostic.

## Conversation Trace Boundaries

- `conversation/trace-snapshot.ts` is the UI-safe contract for one trace inside a conversation.
- `conversation/trace-service.ts` owns server-side snapshot assembly from stored spans.
- `ConversationTraceSnapshot` is span-derived only. Do not add evaluation, judgement, or review fields.
- `conversation/evidence-query-service.ts` owns observed-conversation activity and evidence query shapes. Memory extraction and API application services consume these types directly; observability must not depend on deliverable checks or task execution.
- Adapters that bind analysis scheduling to a `TraceStore` are composition concerns and live in `@provon/api/composition`, not in this package.

## Trace Boundaries

- `trace/store.ts` defines the `TraceStore` port and persistence contracts.
- `trace/overview.ts` owns UI-safe trace overview metadata (`TraceOverview`, `TraceSpanSummary`).
- `trace/semantic-projection.ts` owns the semantic projection of GenAI-relevant spans inside one trace.
- `trace-summary/read-model.ts` owns the stored summary row types (`TraceSummary`, `ConversationSummary`, `ObservedUserSummary`).
- `trace-summary/query-service.ts` owns the summary query service interface.
- `guardrails/hits.ts` owns database-agnostic event interpretation and hit-count semantics; `guardrails/query-service.ts` owns the independent Guardrail statistics interface. Generic Span ingestion must not depend on them.
- `trace-summary/rule.ts` owns trace-summary predicate rules.
- `telemetry-normalizer.ts` owns read-path normalization only. Ingest-time cost enrichment lives in `telemetry-span-write.ts` so read-only Workers do not bundle the model price catalog.

## Test Doubles

- Tests declare short local stubs and `vi.fn()` spies plus canned rows that call the real projection functions; complete in-memory store fakes (trace store, summary query service) are not maintained as parallel implementations.
- Do not add complete reimplementations of filtering, pagination, budget truncation, or aggregation. No shared executable runner, harness, or setup helper under any name; keep per-test setup local to the concrete `*.test.ts` and reuse production detectors or concrete pure functions. `__fixtures__/` holds static samples and narrow builders; `__mocks__/` holds port stubs; neither holds an executable setup runner.
- Test-only files (`*.test.ts` / `*.spec.ts`) and the `__tests__/`, `__fixtures__/`, `__mocks__/`, and `test/` directories follow `scripts/tooling/test-boundaries.ts` (`isTestSource`); production code must not import them and package builds/exports must exclude them. Exclusion alone is not layout compliance: a declared bootstrap (pool `setupFiles`, Worker entry/env bindings) must be referenced by its config entry and must not export reusable setup functions; other setup belongs in the consuming test. Cross-package tests reach test-only sources through explicit relative source path; fixed workspace IDs stay with the consuming tests.

## Consumer Rules

- Browser UI code must import dashboard definitions, schema, metadata, options, and chart time-buckets only from the relevant `@provon/observability/dashboards/*` public subpath.
- Browser UI code must import general time-window primitives (range presets, default range, parsing/resolution/clamping) from `@provon/observability/time-range`, never from `@provon/observability/dashboards/*`.
- Browser UI code must import conversation trace types only from `@provon/observability/conversation/trace-snapshot`, never from `conversation/trace-service.ts`.
- API/server code may import query compilation from `@provon/telemetry-store` (e.g., `executeWidgetQueryWithPriorRange`).
- Control-plane persistence code should prefer `@provon/observability/dashboards/definition` and `@provon/observability/dashboards/normalizer` unless it actually needs query compilation.
- Do not move SQL declarations into `@provon/observability/dashboards/*`; doing so leaks backend query details into browser bundles.
- Runtime worker code (`IngestWorker`) lives in `@provon/api/observability/ingest-worker`; this package only owns the ingest queue contract (`ingest/queue.ts`).

## Change Guidance

- When adding a metric, dimension, or filter, update the UI-safe view metadata in `views/spans.ts` or the relevant view declaration under observability, and the database-side SQL bindings under `@provon/telemetry-store`.
- Keep public `@provon/observability/dashboards/*` modules stable and free of runtime or heavy static dependencies that are unsuitable for browser bundles.
- Run `pnpm --filter @provon/observability typecheck` after changing this directory.
- If exported contract files change, rebuild observability before checking downstream packages.
