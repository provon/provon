import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DashboardQueryWidgetDefinition } from '@provon/observability/dashboards/query-service';
import {
  OTelLogRecordSchema,
  OTelMetricPointSchema,
  OTelSpanSchema,
} from '@provon/telemetry-schema';
import type { BasinSqlTelemetryConfig } from '../../config/worker-config.js';
import { prepareTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { CompiledSqlQuery } from '@provon/telemetry-store/sql/query-executor';
import {
  createWorkerObservabilityServices,
  workerEnabledOtlpSignals,
  workerBasinCatalogTelemetryTables,
} from '../assembly.js';
import {
  createAppendOnlyTelemetryStores,
  createTraceSummaryAppender,
} from '@provon/telemetry-store/append-only/stores';
import type {
  TelemetryWarehouseAppendRequest,
  TelemetryWarehouseExecutor,
} from '@provon/telemetry-store/warehouse';
import type { TraceSummaryWritableRow } from '@provon/telemetry-store/summaries/writable-rows';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const projectOrganizations = {
  resolveOrganizationId: async () => TEST_ORGANIZATION_ID,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Worker Basin Catalog telemetry store', () => {
  it('appends one span row with projected and raw fields through the warehouse executor', async () => {
    const appendRequests: TelemetryWarehouseAppendRequest[] = [];
    const stores = createAppendOnlyTelemetryStores({
      readExecutor: unusedReadExecutor(),
      writeExecutor: warehouseExecutor(appendRequests),
      projectOrganizations,
    });

    await stores.traceStore.appendSpans(
      TEST_PROJECT_ID,
      [
        prepareTelemetrySpanForWrite(
          OTelSpanSchema.parse({
            trace_id: 'trace_1',
            span_id: 'span_1',
            name: 'root',
            start_ms: 1,
            end_ms: 2,
          }),
        ),
      ],
      {
        sources: [
          {
            jobId: 'job_1',
            idempotencyKey: 'project_1:traces:sha_1',
            firstRecordIndex: 0,
            recordCount: 1,
          },
        ],
      },
    );

    expect(appendRequests).toHaveLength(1);
    expect(appendRequests[0]?.organizationId).toBe(TEST_ORGANIZATION_ID);
    expect(appendRequests[0]?.rows.spans?.[0]).toMatchObject({
      project_id: TEST_PROJECT_ID,
      trace_id: 'trace_1',
      span_id: 'span_1',
      event_date: '1970-01-01',
      name: 'root',
      raw_span_json: expect.any(String),
      cost_metadata_json: expect.any(String),
    });
    expect(appendRequests[0]?.sources).toEqual([
      {
        jobId: 'job_1',
        idempotencyKey: 'project_1:traces:sha_1',
        firstRecordIndex: 0,
        recordCount: 1,
      },
    ]);
  });

  it('stores null payload fields when configured for projected-only retention', async () => {
    const appendRequests: TelemetryWarehouseAppendRequest[] = [];
    const stores = createAppendOnlyTelemetryStores({
      readExecutor: unusedReadExecutor(),
      writeExecutor: warehouseExecutor(appendRequests),
      projectOrganizations,
      payloadRetentionPolicy: 'projected-only',
    });

    await stores.traceStore.appendSpans(TEST_PROJECT_ID, [
      prepareTelemetrySpanForWrite(
        OTelSpanSchema.parse({
          trace_id: 'trace_1',
          span_id: 'span_1',
          name: 'root',
          start_ms: 1,
          end_ms: 2,
        }),
      ),
    ]);

    expect(appendRequests[0]?.rows.spans).toHaveLength(1);
    expect(appendRequests[0]?.rows.spans?.[0]).toMatchObject({
      raw_span_json: null,
      cost_metadata_json: null,
    });
  });

  it('does not stringify raw span payloads when payload retention is disabled', async () => {
    const appendRequests: TelemetryWarehouseAppendRequest[] = [];
    const stores = createAppendOnlyTelemetryStores({
      readExecutor: unusedReadExecutor(),
      writeExecutor: warehouseExecutor(appendRequests),
      projectOrganizations,
      payloadRetentionPolicy: 'projected-only',
    });
    const span = prepareTelemetrySpanForWrite(
      OTelSpanSchema.parse({
        trace_id: 'trace_1',
        span_id: 'span_1',
        name: 'root',
        start_ms: 1,
        end_ms: 2,
      }),
    );
    const sourceSpan = {
      ...span.sourceSpan,
      toJSON() {
        throw new Error('raw span payload should not be serialized');
      },
    };

    await expect(
      stores.traceStore.appendSpans(TEST_PROJECT_ID, [{ ...span, sourceSpan }]),
    ).resolves.toBeUndefined();

    expect(appendRequests[0]?.rows.spans).toHaveLength(1);
    expect(appendRequests[0]?.rows.spans?.[0]?.raw_span_json).toBeNull();
  });

  it('passes the Worker payload retention env policy into telemetry stores', async () => {
    const appendRequests: TelemetryWarehouseAppendRequest[] = [];
    const observability = createWorkerObservabilityServices(
      workerBasinSqlConfig(),
      {
        PROVON_TELEMETRY_PAYLOAD_RETENTION: 'projected-only',
        PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: bindingFor(warehouseExecutor(appendRequests)),
      },
      { projectOrganizations },
    );

    await observability.traceStore.appendSpans(TEST_PROJECT_ID, [
      prepareTelemetrySpanForWrite(
        OTelSpanSchema.parse({
          trace_id: 'trace_1',
          span_id: 'span_1',
          name: 'root',
          start_ms: 1,
          end_ms: 2,
        }),
      ),
    ]);

    expect(appendRequests[0]?.rows.spans).toHaveLength(1);
    expect(appendRequests[0]?.rows.spans?.[0]?.raw_span_json).toBeNull();
  });

  it('appends logs and metrics without raw payload buckets', async () => {
    const appendRequests: TelemetryWarehouseAppendRequest[] = [];
    const stores = createAppendOnlyTelemetryStores({
      readExecutor: unusedReadExecutor(),
      writeExecutor: warehouseExecutor(appendRequests),
      projectOrganizations,
    });

    await stores.logStore.appendLogs(TEST_PROJECT_ID, [
      OTelLogRecordSchema.parse({
        time_ms: 1,
        severity_text: 'INFO',
        body: 'hello',
      }),
    ]);
    await stores.metricStore.appendMetrics(TEST_PROJECT_ID, [
      OTelMetricPointSchema.parse({
        metric_name: 'gen_ai.client.token.usage',
        type: 'sum',
        time_ms: 1,
        value: 42,
        aggregation_temporality: 'CUMULATIVE',
        is_monotonic: true,
      }),
    ]);

    expect(appendRequests).toHaveLength(2);
    expect(Object.keys(appendRequests[0]!.rows)).toEqual(['logs']);
    expect(Object.keys(appendRequests[1]!.rows)).toEqual(['metrics']);
    expect(appendRequests[0]?.rows.logs?.[0]).toMatchObject({
      project_id: TEST_PROJECT_ID,
      event_date: '1970-01-01',
      body_preview: 'hello',
    });
    expect(appendRequests[1]?.rows.metrics?.[0]).toMatchObject({
      project_id: TEST_PROJECT_ID,
      event_date: '1970-01-01',
      metric_name: 'gen_ai.client.token.usage',
      value: 42,
    });
  });

  it('enables only the traces OTLP signal when the telemetry warehouse executor is bound', () => {
    expect(
      workerEnabledOtlpSignals({
        PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: bindingFor(warehouseExecutor([])),
      }),
    ).toEqual(['traces']);
    expect(workerEnabledOtlpSignals({})).toEqual([]);
  });

  it('keeps Worker read queries on org-scoped append-only spans when explicitly configured', async () => {
    const queries = captureBasinSqlQueries();
    const observability = createWorkerObservabilityServices(
      workerBasinSqlConfig(),
      {
        PROVON_TELEMETRY_QUERY_SOURCE: 'append-only-spans',
        PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: bindingFor(warehouseExecutor([])),
      },
      { projectOrganizations },
    );
    await observability.summaryQueryService.listTraces(TEST_PROJECT_ID);
    await observability.dashboardQueryService.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [totalTracesWidget()],
      1_000,
      2_000,
    );

    const namespace = workerBasinCatalogTelemetryTables(TEST_ORGANIZATION_ID).namespace;
    expect(queries.sql()).toContain('row_number() OVER');
    expect(queries.sql()).toContain(`FROM "${namespace}"."spans"`);
    expect(queries.sql()).not.toContain('"provon"."spans"');
  });

  it('routes Worker observation and dashboard reads through org-scoped append-only summary read models by default', async () => {
    const queries = captureBasinSqlQueries();
    const observability = createWorkerObservabilityServices(
      workerBasinSqlConfig(),
      { PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: bindingFor(warehouseExecutor([])) },
      { projectOrganizations },
    );
    await observability.summaryQueryService.listTraces(TEST_PROJECT_ID);
    await observability.dashboardQueryService.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [totalTracesWidget(), tracesOverTimeWidget()],
      1_000,
      2_000,
    );

    const namespace = workerBasinCatalogTelemetryTables(TEST_ORGANIZATION_ID).namespace;
    const sql = queries.sql();
    expect(sql).toContain('"deduped_trace_summaries" AS');
    expect(sql).toContain('FROM "deduped_trace_summaries"');
    expect(sql).toContain('PARTITION BY project_id, trace_id');
    expect(sql).toContain(`FROM "${namespace}"."trace_summaries"`);
    expect(sql).toContain(
      '(CAST(started_at AS BIGINT) - (CAST(started_at AS BIGINT) % 3600000)) AS time_key',
    );
    expect(sql).not.toContain('"provon"."trace_summaries"');
    expect(sql).not.toContain('time_bucket_aggregates');
  });

  it('treats an unmaterialized organization summary table as an empty read model', async () => {
    const queries: string[] = [];
    const namespace = workerBasinCatalogTelemetryTables(TEST_ORGANIZATION_ID).namespace;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        const sql = typeof body.query === 'string' ? body.query : '';
        queries.push(sql);
        if (sql.includes('"trace_summaries"')) {
          return new Response(
            JSON.stringify({
              errors: [
                {
                  code: 40010,
                  message: `iceberg table not found "${namespace}.trace_summaries"`,
                },
              ],
            }),
            { status: 404, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ success: true, result: { rows: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const observability = createWorkerObservabilityServices(
      workerBasinSqlConfig(),
      { PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: bindingFor(warehouseExecutor([])) },
      { projectOrganizations },
    );
    const range = { startMs: 1_000, endMs: 2_000 };

    await expect(
      Promise.all([
        observability.summaryQueryService.listTraces(TEST_PROJECT_ID),
        observability.summaryQueryService.listConversations(TEST_PROJECT_ID),
        observability.summaryQueryService.listUsers(TEST_PROJECT_ID),
        observability.summaryQueryService.getTraceStats(TEST_PROJECT_ID, {
          range,
          bucketMs: 100,
        }),
      ]),
    ).resolves.toEqual([
      [],
      [],
      [],
      {
        start_ms: range.startMs,
        end_ms: range.endMs,
        bucket_ms: 100,
        buckets: [],
        issue_counts: { all: 0, errors: 0, guardrails: 0 },
      },
    ]);
    const dashboard = await observability.dashboardQueryService.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [totalTracesWidget(), tracesOverTimeWidget()],
      range.startMs,
      range.endMs,
    );

    expect(dashboard.widgets).toMatchObject([
      {
        status: 'success',
        widget: { id: 'widget_total_traces' },
        result: { rows: [] },
      },
      {
        status: 'success',
        widget: { id: 'widget_traces_over_time' },
        result: { rows: [] },
      },
    ]);
    expect(queries.join('\n')).toContain('"trace_summaries"');
    expect(queries.join('\n')).not.toContain('"spans"');
  });

  it('treats uninitialized organization telemetry tables as empty billing usage', async () => {
    const queries: string[] = [];
    const namespace = workerBasinCatalogTelemetryTables(TEST_ORGANIZATION_ID).namespace;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        const sql = typeof body.query === 'string' ? body.query : '';
        queries.push(sql);
        const missingTable =
          ['spans', 'logs', 'metrics'].find((table) => sql.includes(`"${namespace}"."${table}"`)) ??
          null;
        if (missingTable) {
          return new Response(
            JSON.stringify({
              errors: [
                {
                  code: 40010,
                  message: `iceberg table not found "${namespace}.${missingTable}"`,
                },
              ],
            }),
            { status: 404, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ success: true, result: { rows: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const observability = createWorkerObservabilityServices(
      workerBasinSqlConfig(),
      { PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: bindingFor(warehouseExecutor([])) },
      { projectOrganizations },
    );

    await expect(
      observability.telemetryUsageQueryService.getTelemetryUsage({
        organizationId: TEST_ORGANIZATION_ID,
        projectIds: [TEST_PROJECT_ID],
        start: new Date(1_000),
        end: new Date(2_000),
      }),
    ).resolves.toEqual({
      periodStart: 1_000,
      periodEnd: 2_000,
      spans: 0,
      logs: 0,
      metrics: 0,
      dataEvents: 0,
    });
    expect(queries.join('\n')).toContain('"spans"');
    expect(queries.join('\n')).toContain('"logs"');
    expect(queries.join('\n')).toContain('"metrics"');
  });

  it('treats an uninitialized organization spans table as empty conversation activity', async () => {
    const namespace = workerBasinCatalogTelemetryTables(TEST_ORGANIZATION_ID).namespace;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            errors: [
              {
                code: 40010,
                message: `iceberg table not found "${namespace}.spans"`,
              },
            ],
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    const observability = createWorkerObservabilityServices(
      workerBasinSqlConfig(),
      { PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: bindingFor(warehouseExecutor([])) },
      { projectOrganizations },
    );

    await expect(
      observability.conversationEvidenceQueryService.listConversationActivities(
        TEST_PROJECT_ID,
        { startMs: 1_000, endMs: 2_000 },
        { limit: 10 },
      ),
    ).resolves.toEqual({ items: [], nextCursor: null });
    await expect(
      observability.conversationEvidenceQueryService.conversationActivity(
        TEST_PROJECT_ID,
        'conversation-1',
      ),
    ).resolves.toBeNull();
  });

  it('treats uninitialized organization log and metric tables as empty reads', async () => {
    const namespace = workerBasinCatalogTelemetryTables(TEST_ORGANIZATION_ID).namespace;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        const sql = typeof body.query === 'string' ? body.query : '';
        const missingTable =
          ['logs', 'metrics'].find((table) => sql.includes(`"${namespace}"."${table}"`)) ?? null;
        if (missingTable) {
          return new Response(
            JSON.stringify({
              errors: [
                {
                  code: 40010,
                  message: `iceberg table not found "${namespace}.${missingTable}"`,
                },
              ],
            }),
            { status: 404, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ success: true, result: { rows: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const observability = createWorkerObservabilityServices(
      workerBasinSqlConfig(),
      { PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: bindingFor(warehouseExecutor([])) },
      { projectOrganizations },
    );

    await expect(observability.logStore.listLogs(TEST_PROJECT_ID, { limit: 10 })).resolves.toEqual({
      logs: [],
      pagination: { limit: 10, nextCursor: null },
    });
    await expect(observability.logStore.countLogs(TEST_PROJECT_ID)).resolves.toBe(0);
    await expect(
      observability.metricStore.listMetrics(TEST_PROJECT_ID, { limit: 10 }),
    ).resolves.toEqual({
      metrics: [],
      pagination: { limit: 10, nextCursor: null },
    });
    await expect(observability.metricStore.countMetrics(TEST_PROJECT_ID)).resolves.toBe(0);
  });

  it('preserves Basin SQL failures that are not a missing source table', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(JSON.stringify({ error: 'query service unavailable' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const observability = createWorkerObservabilityServices(
      workerBasinSqlConfig(),
      { PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: bindingFor(warehouseExecutor([])) },
      { projectOrganizations },
    );

    await expect(observability.summaryQueryService.listTraces(TEST_PROJECT_ID)).rejects.toThrow(
      /query service unavailable/,
    );
    await expect(observability.logStore.listLogs(TEST_PROJECT_ID, { limit: 10 })).rejects.toThrow(
      /query service unavailable/,
    );
    const dashboard = await observability.dashboardQueryService.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [totalTracesWidget()],
      1_000,
      2_000,
    );
    expect(dashboard.widgets).toMatchObject([
      {
        status: 'error',
        error: expect.objectContaining({
          message: expect.stringMatching(/query service unavailable/),
        }),
      },
    ]);
  });

  it('writes generated derived read-model rows through the telemetry warehouse executor', async () => {
    const appendRequests: TelemetryWarehouseAppendRequest[] = [];
    const writer = createTraceSummaryAppender(
      warehouseExecutor(appendRequests),
      projectOrganizations,
    );

    await writer.appendTraceSummaries(TEST_PROJECT_ID, [traceSummaryRow()]);

    expect(appendRequests).toEqual([
      {
        organizationId: TEST_ORGANIZATION_ID,
        rows: {
          traceSummaries: [traceSummaryRow()],
        },
        sources: [
          {
            jobId: 'trace-summary:trace_1',
            idempotencyKey: expect.stringMatching(/^trace-summary:v1:project_1:trace_1:/),
            firstRecordIndex: 0,
            recordCount: 1,
          },
        ],
      },
    ]);
  });
});

function traceSummaryRow(): TraceSummaryWritableRow {
  return {
    project_id: 'project_1',
    trace_id: 'trace_1',
    event_date: '1970-01-01',
    root_span_id: 'span_root',
    root_span_name: 'root',
    root_span_started_at: 1,
    started_at: 1,
    finished_at: 10,
    duration_ms: 9,
    span_count: 2,
    error_span_count: 0,
    status: 'OK',
    user_id: 'user_1',
    user_hash: null,
    conversation_id: 'conversation_1',
    environments: ['production'],
    types: ['trace'],
    models: ['gpt-test'],
    providers: ['openai'],
    agents: [],
    workflows: [],
    input_tokens: 10,
    output_tokens: 20,
    reasoning_output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    total_cost_usd: 0.01,
    input_preview: 'hello',
    output_preview: 'world',
    first_ingested_at: 2,
    last_ingested_at: 11,
    updated_at: 11,
  };
}

function warehouseExecutor(
  appendRequests: TelemetryWarehouseAppendRequest[],
): TelemetryWarehouseExecutor {
  return {
    async appendRows(request) {
      appendRequests.push(request);
      const rowsAppended = Object.values(request.rows).reduce(
        (total, rows) => total + (rows?.length ?? 0),
        0,
      );
      return { rowsAppended };
    },
    async executeRetentionDelete() {
      throw new Error('unexpected telemetry warehouse retention delete during test');
    },
  };
}

function bindingFor(executor: TelemetryWarehouseExecutor) {
  return {
    fetch: vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      const body = (await request.json()) as unknown;
      if (url.pathname === '/append') {
        return Response.json(await executor.appendRows(body as TelemetryWarehouseAppendRequest));
      }
      return Response.json({ error: 'not found' }, { status: 404 });
    }),
  };
}

function unusedReadExecutor() {
  return {
    async execute(query: CompiledSqlQuery) {
      throw new Error(`unexpected Basin SQL read during append test: ${query.sql}`);
    },
  };
}

function captureBasinSqlQueries(): { sql(): string } {
  const queries: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      const sql = typeof body.query === 'string' ? body.query : '';
      queries.push(sql);
      return new Response(JSON.stringify({ success: true, result: { rows: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return { sql: () => queries.join('\n') };
}

function totalTracesWidget(): DashboardQueryWidgetDefinition {
  return {
    id: 'widget_total_traces',
    title: 'Total Traces',
    query: {
      view: 'spans',
      shape: 'single',
      metric: 'total_traces',
    },
  };
}

function tracesOverTimeWidget(): DashboardQueryWidgetDefinition {
  return {
    id: 'widget_traces_over_time',
    title: 'Traces over Time',
    query: {
      view: 'spans',
      shape: 'timeseries',
      metric: 'total_traces',
      timeBucket: 'hour',
    },
  };
}

function workerBasinSqlConfig(): BasinSqlTelemetryConfig {
  return {
    kind: 'cloudflare-basin-sql',
    accountId: 'account_1',
    bucketName: 'telemetry',
    namespace: 'provon',
    apiToken: 'token_1',
    spansTable: 'spans',
    logsTable: 'logs',
    metricsTable: 'metrics',
  };
}
