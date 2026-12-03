import { afterEach, describe, expect, it } from 'vitest';
import { createDuckDBExecutor, type DuckDBExecutor } from './query-executor.js';
import { ensureDuckDBTelemetrySchema } from './schema.js';
import { DuckDBTraceStore } from '@provon/telemetry-store/traces/trace-store';
import { createDuckDBTelemetrySummaryQueryService } from '@provon/telemetry-store/queries/telemetry-summary-query-service';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { DuckDBUsageFactStore } from '@provon/telemetry-store/usage/duckdb-usage-fact-store';
import { buildRawUsageFactRows } from '@provon/api/bindings/warehouse-usage-recorder';
import { queryRawUsageFactDailyTotals } from '@provon/telemetry-store/usage/usage-fact-totals';

let executor: DuckDBExecutor;
afterEach(async () => {
  await executor?.close();
});
describe('DuckDB telemetry schema', () => {
  it('persists metered object identities, receipt times and token models with idempotent replay', async () => {
    executor = createDuckDBExecutor({ localPath: ':memory:' });
    await ensureDuckDBTelemetrySchema(executor);
    const rows = buildRawUsageFactRows(
      [
        {
          organizationId: 'org_1',
          projectId: 'p',
          meter: 'model_tokens',
          meteredObjectId: 'call-1',
          usageUnits: 12,
          requestedModel: 'auto',
          resolvedModel: 'deepseek/deepseek-chat',
          tokenUsage: { input: 10, cacheRead: 0, cacheWrite: 0, output: 2, reasoning: 0 },
          occurredAt: 100,
        },
        {
          organizationId: 'org_1',
          projectId: 'p',
          meter: 'telemetry_records',
          meteredObjectId: 'span-1',
          usageUnits: 1,
          occurredAt: 100,
        },
      ],
      110,
    );
    const store = new DuckDBUsageFactStore({ executor });
    await store.appendUsageFacts({ organizationId: 'org_1', rows });
    await store.appendUsageFacts({ organizationId: 'org_1', rows });
    const { rows: columns } = await executor.execute<{ column_name: string }>({
      sql: "SELECT column_name FROM information_schema.columns WHERE table_name = 'usage_facts'",
      params: [],
    });
    const names = columns.map((column) => column.column_name);
    expect(names).toContain('metered_object_id');
    expect(names).toContain('recorded_at');
    expect(names).not.toContain('source_id');
    expect(names).not.toContain('ingested_at');
    expect(names).toContain('occurred_at');
    expect(names).not.toContain('event_date');
    const result = await executor.execute({
      sql: 'SELECT meter, metered_object_id, recorded_at, requested_model, resolved_model FROM usage_facts ORDER BY meter',
      params: [],
    });
    expect(result.rows).toEqual([
      {
        meter: 'model_tokens',
        metered_object_id: 'call-1',
        recorded_at: 110n,
        requested_model: 'auto',
        resolved_model: 'deepseek/deepseek-chat',
      },
      {
        meter: 'telemetry_records',
        metered_object_id: 'span-1',
        recorded_at: 110n,
        requested_model: null,
        resolved_model: null,
      },
    ]);
  });

  it('derives UTC day buckets from occurred_at across midnight', async () => {
    executor = createDuckDBExecutor({ localPath: ':memory:' });
    await ensureDuckDBTelemetrySchema(executor);
    const midnight = Date.UTC(2026, 0, 15);
    const rows = buildRawUsageFactRows(
      [
        {
          organizationId: 'org_1',
          projectId: 'p',
          meter: 'telemetry_records',
          meteredObjectId: 'before-midnight',
          usageUnits: 1,
          occurredAt: midnight - 1,
        },
        {
          organizationId: 'org_1',
          projectId: 'p',
          meter: 'telemetry_records',
          meteredObjectId: 'at-midnight',
          usageUnits: 2,
          occurredAt: midnight,
        },
      ],
      1,
    );
    await new DuckDBUsageFactStore({ executor }).appendUsageFacts({
      organizationId: 'org_1',
      rows,
    });

    const totals = await queryRawUsageFactDailyTotals(executor, 'usage_facts', {
      organizationId: 'org_1',
    });

    expect(totals.map((total) => ({ day: total.day, units: total.units }))).toEqual([
      { day: '2026-01-14', units: 1 },
      { day: '2026-01-15', units: 2 },
    ]);
  });

  it('creates event facts without a span guardrail projection and initializes idempotently', async () => {
    executor = createDuckDBExecutor({ localPath: ':memory:' });
    await ensureDuckDBTelemetrySchema(executor);
    const span = normalizeTelemetrySpan({
      trace_id: 'trace-a',
      span_id: 'span-a',
      name: 'chat',
      start_ms: 100,
      end_ms: 120,
      events: [0, 1].map(() => ({
        name: 'provon.guard.match',
        time_ms: 110,
        attributes: { 'provon.guard.plugin.id': 'provon.guard.pii' },
      })),
    });
    const store = new DuckDBTraceStore({ executor });
    await store.appendSpans('p', [{ sourceSpan: span, enrichedSpan: span }]);
    const { rows: columns } = await executor.execute<{ column_name: string }>({
      sql: "SELECT column_name FROM information_schema.columns WHERE table_name = 'spans'",
      params: [],
    });
    expect(columns.map((column) => column.column_name)).toContain('events_json');
    expect(columns.map((column) => column.column_name)).not.toContain('guardrail_hits');
    await store.materializeSummariesForTraceIds('p', ['trace-a']);
    await ensureDuckDBTelemetrySchema(executor);
    await ensureDuckDBTelemetrySchema(executor);
    const service = createDuckDBTelemetrySummaryQueryService({ executor });
    const stats = await service.getGuardrailStats('p', {
      range: { startMs: 0, endMs: 200 },
      pluginIds: ['provon.guard.pii'],
    });
    expect(stats.rules).toEqual([{ pluginId: 'provon.guard.pii', hitCount: 2, traceCount: 1 }]);
    expect(
      (
        await service.listTraces('p', {
          filters: [
            {
              type: 'arrayOptions',
              column: 'guardrail_rules',
              operator: 'any of',
              value: ['provon.guard.pii'],
            },
          ],
          range: stats.range,
        })
      )[0]?.guardrail_hits,
    ).toEqual({ 'provon.guard.pii': 2 });
  });
});
