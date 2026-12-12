import type { GuardrailQueryService } from '@provon/observability/guardrails/query-service';
import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type {
  TelemetrySummaryQueryService,
  TraceSummary,
} from '@provon/observability/trace-summary/query-service';
import type { TraceStore } from '@provon/observability/trace/store';
import { GUARDRAIL_PLUGIN_IDS } from '@provon/guardrails/catalog';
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

  it('pages a conversation span forest with an older-turn cursor and reports span truncation', async () => {
    const rows = [
      {
        trace_id: 't-1',
        started_at: 10,
        root_span_name: 'turn-1',
        span_count: 2,
        conversation_id: 'conv-1',
      },
      {
        trace_id: 't-0',
        started_at: 5,
        root_span_name: 'turn-0',
        span_count: 1,
        conversation_id: 'conv-1',
      },
    ] as TraceSummary[];
    const listTraces = vi.fn(async () => rows);
    const listTraceSpansForTraceIds = vi.fn(async () => ({ spans: [], truncated: true }));
    const app = createTraceRoutes({
      traceStore: { listTraceSpansForTraceIds } as unknown as TraceStore,
      summaryQueryService: { listTraces } as unknown as TelemetrySummaryQueryService &
        GuardrailQueryService,
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
    });

    const response = await app.request(
      `/v1/projects/${TEST_PROJECT_ID}/conversations/conv-1/spans?traceLimit=1&cursor=${encodeURIComponent('20\tt-2')}`,
    );

    expect(response.status).toBe(200);
    expect(listTraces).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({
        limit: 2,
        cursor: { startedAt: 20, traceId: 't-2' },
        filters: [
          {
            type: 'stringOptions',
            column: 'conversationId',
            operator: 'any of',
            value: ['conv-1'],
          },
        ],
      }),
    );
    expect(await response.json()).toMatchObject({
      traceGroups: [{ traceId: 't-1', turnNumber: 1 }],
      totalSpanCount: 0,
      expectedSpanCount: 2,
      spansTruncated: true,
      hasMoreTraces: true,
      nextCursor: '10\tt-1',
    });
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

  it('aggregates every catalog rule when pluginId is omitted', async () => {
    const getGuardrailStats = vi.fn(async (_projectId, opts) => ({
      range: opts.range,
      rules: [],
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
      `/v1/projects/${TEST_PROJECT_ID}/traces/guardrail-stats?range=0-200`,
    );
    expect(response.status).toBe(200);
    expect(getGuardrailStats).toHaveBeenCalledWith(TEST_PROJECT_ID, {
      range: { startMs: 0, endMs: 200 },
      pluginIds: Object.values(GUARDRAIL_PLUGIN_IDS),
    });
  });
});
