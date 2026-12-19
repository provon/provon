import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TelemetryPipelineEnv } from '../env.js';
import { getTelemetryPipelineRuntime } from './composition.js';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {},
}));

const mocks = vi.hoisted(() => ({
  createTraceSummaryProjector: vi.fn(),
  createRequiredD1SqlExecutor: vi.fn(),
  createWorkerMetaDb: vi.fn(),
  createWorkerObservabilityServices: vi.fn(),
  createOtlpProtobufDecoders: vi.fn(),
  createWorkerBasinSqlExecutor: vi.fn(),
  createWorkerRuntimeAdapters: vi.fn(),
  createTraceSummaryAppender: vi.fn(),
  createWorkerTelemetryWarehouseExecutor: vi.fn(),
  loadWorkerConfigFromBindings: vi.fn(),
  runWorkerTelemetryDataRetentionOnce: vi.fn(),
}));

vi.mock('@provon/telemetry-store/traces/append-only-trace-summary-projector', () => ({
  createTraceSummaryProjector: mocks.createTraceSummaryProjector,
}));

vi.mock('../platform/r2/blob-store.js', () => ({
  resolveR2BlobStore: vi.fn(() => undefined),
}));

vi.mock('../config/worker-config.js', () => ({
  loadWorkerConfigFromBindings: mocks.loadWorkerConfigFromBindings,
}));

vi.mock('../platform/d1/sql-executor.js', () => ({
  createRequiredD1SqlExecutor: mocks.createRequiredD1SqlExecutor,
}));

vi.mock('../platform/d1/metering-db.js', () => ({
  createWorkerMeteringDb: vi.fn(() => ({})),
}));

vi.mock('../platform/d1/meta-db.js', () => ({
  createWorkerMetaDb: mocks.createWorkerMetaDb,
}));

vi.mock('../telemetry/assembly.js', () => ({
  createWorkerObservabilityServices: mocks.createWorkerObservabilityServices,
}));

vi.mock('@provon/observability/otlp/protobuf', () => ({
  createOtlpProtobufDecoders: mocks.createOtlpProtobufDecoders,
}));

vi.mock('@provon/telemetry-store/append-only/stores', () => ({
  createTraceSummaryAppender: mocks.createTraceSummaryAppender,
}));

vi.mock('../telemetry/query/basin-sql-executor.js', () => ({
  cloudflareBasinSqlConnectionFingerprint: vi.fn(() => 'basin-sql-fingerprint'),
  createWorkerBasinSqlExecutor: mocks.createWorkerBasinSqlExecutor,
}));

vi.mock('../platform/runtime-adapters.js', () => ({
  createWorkerRuntimeAdapters: mocks.createWorkerRuntimeAdapters,
}));

vi.mock('../telemetry/retention/job.js', () => ({
  runWorkerTelemetryDataRetentionOnce: mocks.runWorkerTelemetryDataRetentionOnce,
}));

vi.mock('../telemetry/warehouse/executor.js', () => ({
  createWorkerTelemetryWarehouseExecutor: mocks.createWorkerTelemetryWarehouseExecutor,
}));

describe('getTelemetryPipelineRuntime telemetry summary materialization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadWorkerConfigFromBindings.mockReturnValue({
      telemetryBackend: workerTelemetryBackend(),
      otlp: { maxPendingJobs: 100 },
      dataRetention: { intervalMs: 0 },
    });
    mocks.createWorkerMetaDb.mockReturnValue({ kind: 'meta-db' });
    mocks.createRequiredD1SqlExecutor.mockReturnValue({ kind: 'd1-client' });
    mocks.createWorkerObservabilityServices.mockReturnValue({
      traceStore: {},
      logStore: {},
      metricStore: {},
      summaryQueryService: {},
    });
    mocks.createWorkerTelemetryWarehouseExecutor.mockReturnValue({
      kind: 'warehouse-executor',
    });
    mocks.createWorkerBasinSqlExecutor.mockReturnValue({ kind: 'basin-sql-executor' });
    mocks.createTraceSummaryAppender.mockReturnValue({
      appendTraceSummaries: vi.fn(async () => undefined),
    });
    mocks.createTraceSummaryProjector.mockReturnValue({
      projectTraceSummaries: vi.fn(async () => [{}]),
    });
    mocks.createOtlpProtobufDecoders.mockReturnValue({});
    mocks.createWorkerRuntimeAdapters.mockReturnValue({
      createAnalysisStores: vi.fn(() => ({})),
      createIngestQueue: vi.fn(() => ({ kind: 'ingest-queue' })),
      createTraceSummaryMaterializationQueue: vi.fn(() => ({ kind: 'summary-queue' })),
    });
  });

  it('maintains trace summaries and customer metering without a gateway runtime', async () => {
    const env = workerEnv();

    const runtime = await getTelemetryPipelineRuntime(env);

    expect(runtime.traceSummaryMaterialization).toEqual(
      expect.objectContaining({ projector: expect.any(Object), appender: expect.any(Object) }),
    );
    // The shared post-save metering seam is assembled from the resolved billable
    // adapter (neutral D1 ledger by default); both ingest and gateway capture
    // consume this single seam.
    expect(runtime.telemetryMetering).toBeDefined();
    expect(typeof runtime.telemetryMetering.recordSpans).toBe('function');
    expect(typeof runtime.telemetryMetering.recordBatch).toBe('function');
    expect(mocks.createWorkerRuntimeAdapters).toHaveBeenCalledWith(
      env,
      expect.objectContaining({
        enableTraceSummaryMaterializationQueue: true,
      }),
    );
    // No modelInvoker is passed to adapters: the pipeline only enqueues analysis jobs.
    expect(mocks.createWorkerRuntimeAdapters.mock.calls[0]?.[1]).not.toHaveProperty('modelInvoker');
    expect(runtime.memoryExtractionRecorder).toBeUndefined();
  });

  it('assembles the memory recorder only with a gateway binding and rule store', async () => {
    const evidence = { conversationRefsForTraces: vi.fn(async () => []) };
    mocks.createWorkerObservabilityServices.mockReturnValue({
      traceStore: {},
      logStore: {},
      metricStore: {},
      summaryQueryService: {},
      conversationEvidenceQueryService: evidence,
    });
    mocks.createWorkerRuntimeAdapters.mockReturnValue({
      createAnalysisStores: vi.fn(() => ({ ruleStore: { listRules: vi.fn() } })),
      createIngestQueue: vi.fn(() => ({ kind: 'ingest-queue' })),
      createTraceSummaryMaterializationQueue: vi.fn(() => ({ kind: 'summary-queue' })),
    });

    const withoutGateway = workerEnv();
    const plain = await getTelemetryPipelineRuntime(withoutGateway);
    expect(plain.memoryExtractionRecorder).toBeUndefined();

    const withGateway = workerEnv();
    withGateway.PROVON_GATEWAY_RUNTIME = { fetch: vi.fn() } as never;
    const wired = await getTelemetryPipelineRuntime(withGateway);
    expect(wired.memoryExtractionRecorder).toBeDefined();
    expect(typeof wired.memoryExtractionRecorder?.recordTraces).toBe('function');
  });
});

function workerEnv(): TelemetryPipelineEnv {
  return {
    PROVON_VERSION: 'test',
    PROVON_META_DB: {} as D1Database,
    PROVON_METERING_DB: {} as D1Database,
    PROVON_BLOB_BUCKET: {} as R2Bucket,
    PROVON_AUTH_SECRET: 'secret',
    PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
    PROVON_TELEMETRY_QUERY_SOURCE: 'summaries',
    PROVON_TELEMETRY_PAYLOAD_RETENTION: 'all',
    PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
    PROVON_BASIN_SQL_BUCKET: 'telemetry',
    PROVON_BASIN_SQL_NAMESPACE: 'provon',
    PROVON_BASIN_SQL_TOKEN: 'token_1',
    PROVON_OTLP_MAX_BYTES: '1024',
    PROVON_OTLP_MAX_BATCH_BYTES: '2048',
    PROVON_OTLP_MAX_JOB_BYTES: '1024',
    PROVON_OTLP_WORKER_BATCH_SIZE: '100',
    PROVON_OTLP_FLUSH_MAX_ROWS: '100',
    PROVON_OTLP_MAX_PENDING_JOBS: '100',
    PROVON_INGEST_QUEUE: { send: vi.fn(async () => undefined) },
    PROVON_INGEST_DLQ: { send: vi.fn(async () => undefined) },
    PROVON_TELEMETRY_SUMMARY_QUEUE: { send: vi.fn(async () => undefined) },
    PROVON_DIAGNOSTICS_COORDINATOR: {
      getByName: vi.fn(() => ({
        schedule: vi.fn(),
        claim: vi.fn(),
        complete: vi.fn(),
        fail: vi.fn(),
      })),
    },
    PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: {
      fetch: vi.fn(async () => Response.json({ ok: true })),
    },
  };
}

function workerTelemetryBackend() {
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
