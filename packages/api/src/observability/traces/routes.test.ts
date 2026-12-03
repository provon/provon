import type { GuardrailQueryService } from '@provon/observability/guardrails/query-service';
import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type {
  TelemetrySummaryQueryService,
  TraceSummary,
} from '@provon/observability/trace-summary/query-service';
import type { TraceStore } from '@provon/observability/trace/store';
import { createTraceRoutes } from './routes.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const summary = (id: string, startedAt: number) =>
  ({ trace_id: id, started_at: startedAt }) as TraceSummary;

describe('trace list routes', () => {
  it('passes issue and filters to the service before producing the next-page cursor', async () => {
    const listTraces = vi.fn(async () => [summary('c', 100), summary('b', 100), summary('a', 100)]);
    const app = createTraceRoutes({
      traceStore: {} as TraceStore,
      summaryQueryService: { listTraces } as unknown as TelemetrySummaryQueryService &
        GuardrailQueryService,
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
    });
    const filter = JSON.stringify([
      {
        type: 'arrayOptions',
        column: 'guardrail_rules',
        operator: 'any of',
        value: ['provon.guard.pii'],
      },
      { type: 'number', column: 'duration_ms', operator: '>', value: 100 },
    ]);
    const params = new URLSearchParams({
      limit: '2',
      range: '0-200',
      issue: 'guardrails',
      filter,
    });
    const response = await app.request(`/v1/projects/${TEST_PROJECT_ID}/traces?${params}`);
    expect(response.status).toBe(200);
    expect(listTraces).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({
        limit: 3,
        issue: 'guardrails',
        range: { startMs: 0, endMs: 200 },
        filters: JSON.parse(filter),
      }),
    );
    const body = (await response.json()) as {
      traces: TraceSummary[];
      pagination: { nextCursor: string };
    };
    expect(body.traces.map((trace) => trace.trace_id)).toEqual(['c', 'b']);
    expect(body.pagination.nextCursor).toBe('100\tb');
    params.set('cursor', body.pagination.nextCursor);
    await app.request(`/v1/projects/${TEST_PROJECT_ID}/traces?${params}`);
    expect(listTraces).toHaveBeenLastCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({ cursor: { startedAt: 100, traceId: 'b' }, issue: 'guardrails' }),
    );
  });
  it('passes the same ordinary rule filter to statistics', async () => {
    const getTraceStats = vi.fn(async () => ({ buckets: [] }));
    const app = createTraceRoutes({
      traceStore: {} as TraceStore,
      summaryQueryService: { getTraceStats } as unknown as TelemetrySummaryQueryService &
        GuardrailQueryService,
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
    });
    const filters = [
      {
        type: 'arrayOptions',
        column: 'guardrail_rules',
        operator: 'all of',
        value: ['provon.guard.pii', 'provon.guard.tool-call-denylist'],
      },
    ];
    const params = new URLSearchParams({
      filter: JSON.stringify(filters),
      issue: 'guardrails',
      range: '0-200',
    });
    expect(
      (await app.request(`/v1/projects/${TEST_PROJECT_ID}/traces/stats?${params}`)).status,
    ).toBe(200);
    expect(getTraceStats).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({ filters, issue: 'guardrails', range: { startMs: 0, endMs: 200 } }),
    );
    expect(getTraceStats.mock.calls[0]?.[1]).not.toHaveProperty('guardrail');
  });

  it('queries rule aggregates using one project-scoped time window', async () => {
    const getGuardrailStats = vi.fn(async (_projectId, opts) => ({
      range: opts.range,
      rules: [{ pluginId: 'provon.guard.pii', hitCount: 3, traceCount: 2 }],
    }));
    const app = createTraceRoutes({
      traceStore: {} as TraceStore,
      summaryQueryService: { getGuardrailStats } as unknown as TelemetrySummaryQueryService &
        GuardrailQueryService,
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
    });
    const response = await app.request(
      `/v1/projects/${TEST_PROJECT_ID}/traces/guardrail-stats?range=0-200&pluginId=provon.guard.pii`,
    );
    expect(response.status).toBe(200);
    expect(getGuardrailStats).toHaveBeenCalledWith(TEST_PROJECT_ID, {
      range: { startMs: 0, endMs: 200 },
      pluginIds: ['provon.guard.pii'],
    });
    expect(await response.json()).toMatchObject({ rules: [{ hitCount: 3, traceCount: 2 }] });
  });
});
