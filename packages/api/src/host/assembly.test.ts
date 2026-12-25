import { describe, expect, it } from 'vitest';
import type { BlobStore } from '@provon/observability/blob-store';
import type { DashboardQueryService } from '@provon/observability/dashboards/query-service';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import type { TraceStore } from '@provon/observability/trace/store';
import type { TelemetrySummaryQueryService } from '@provon/observability/trace-summary/query-service';
import type { WarehouseUsageRecorder } from '../bindings/warehouse-usage-recorder.js';
import { createApiHostAssembly, createApiAssembly } from './assembly.js';
import { createBaseApp } from '../http/hono/app.js';

describe('createApiAssembly', () => {
  it('mounts the core routes on every deployment target', async () => {
    const runtime = createApiAssembly({ deploymentTarget: 'test' });

    const health = await runtime.app.request('/healthz');
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toMatchObject({ deploymentTarget: 'test' });
  });
});

describe('createApiHostAssembly', () => {
  it('builds core runtime dependencies through runtime adapters', async () => {
    const blobStore = {} as BlobStore;
    const telemetryInputs: unknown[] = [];
    const runtime = createApiHostAssembly({
      appFactory: ({ base }) => createBaseApp(base),
      deploymentTarget: 'test-backend',
      config: {
        version: 'test',
        otlp: {
          maxBodyBytes: 1234,
          maxBatchBytes: 2,
          maxJobBytes: 3,
          workerIntervalMs: 0,
          workerBatchSize: 1,
          workerLockMs: 1,
          flushMaxRows: 1,
          flushMaxBytes: 1,
          cleanupIntervalMs: 0,
          cleanupOlderThanMs: 1,
          maxPendingJobs: 10,
        },
      },
      metaDb: {},
      metaSql: {} as never,
      usageRecorder: createUsageRecorder(),
      blobStore,
      adapters: {
        createPlatformStores: () => ({
          userStore: {} as never,
          workspaceStore: {} as never,
          accountSettingsStore: {} as never,
          projectApiKeyStore: {} as never,
          userDelegatedAccessStore: {} as never,
          organizationSettingsStore: {} as never,
          projectConnectorsStore: {} as never,
          projectSettingsStore: {} as never,
          gatewaySettingsStore: {} as never,
        }),
        createAnalysisStores: () => ({
          systemWorkspaceCatalog: { resolveOrganizationId: async () => 'org_1' },
        }),
        createObservabilityServices: (input) => {
          telemetryInputs.push(input);
          const traceStore = createTraceStore();
          return {
            traceStore,
            summaryQueryService: createTelemetrySummaryQueryService(),
            dashboardQueryService: {} as DashboardQueryService,
            logStore: createLogStore(),
            metricStore: createMetricStore(),
          };
        },
      },
    });

    const health = await runtime.app.request('/healthz');
    await expect(health.json()).resolves.toMatchObject({
      deploymentTarget: 'test-backend',
      version: 'test',
    });
    expect(runtime.observability.traceStore).toBeDefined();
    expect(runtime.observability.logStore).toBeDefined();
    expect(runtime.observability.metricStore).toBeDefined();
    expect(runtime.observability.summaryQueryService).toBeDefined();
    expect(telemetryInputs).toMatchObject([{ blobStore }]);
    expect(runtime.usageRecorder).toBeDefined();
    expect(runtime.authRouter).toBeDefined();
  });
});

function createTraceStore(): TraceStore {
  return {
    appendSpans: async () => undefined,
    listTraceSpans: async () => [],
    listTraceSpansPage: async () => ({ spans: [], pagination: { limit: 100, nextCursor: null } }),
    getTraceOverview: async () => ({ traceId: 'trace', spans: [] }) as never,
    getSpan: async () => null,
    getConversationSpan: async () => null,
    listSpans: async () => [],
    countSpans: async () => 0,
    clear: async () => undefined,
  };
}

function createUsageRecorder(): WarehouseUsageRecorder {
  return {
    commit: async () => ({ committed: false, factsCommitted: 0 }),
  } as unknown as WarehouseUsageRecorder;
}

function createLogStore(): LogStore {
  return {
    appendLogs: async () => undefined,
    listLogs: async () => ({ logs: [], pagination: { limit: 100, nextCursor: null } }),
    countLogs: async () => 0,
    clearLogs: async () => undefined,
  };
}

function createMetricStore(): MetricStore {
  return {
    appendMetrics: async () => undefined,
    listMetrics: async () => ({ metrics: [], pagination: { limit: 100, nextCursor: null } }),
    countMetrics: async () => 0,
    clearMetrics: async () => undefined,
  };
}

function createTelemetrySummaryQueryService(): TelemetrySummaryQueryService {
  return {
    listTraces: async () => [],
    getTraceStats: (_ctx, opts) => ({
      start_ms: opts.range.startMs,
      end_ms: opts.range.endMs,
      bucket_ms: opts.bucketMs,
      buckets: [],
      issue_counts: { all: 0, errors: 0, guardrails: 0 },
    }),
    listConversations: async () => [],
    listUsers: async () => [],
    flush: async () => undefined,
  };
}
