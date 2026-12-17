import { describe, expect, it, vi } from 'vitest';

import { CloudflareTraceSummaryMaterializationQueue } from '../platform/queues/trace-summary-materialization-queue.js';
import type { OtlpEnv } from '../env.js';
import { getOtlpRuntime } from './composition.js';

const TEST_PROJECT_ID = 'protest';

const otlpAssemblyMock = vi.hoisted(() => ({
  createMetaStoreOtlpDeploymentAdapters: vi.fn((options) => options),
  createOtlpDeployment: vi.fn((opts) => ({
    app: { fetch: vi.fn() },
    stores: {},
    observability: opts.adapters.createObservabilityServices(),
    ingestQueue: opts.adapters.createIngestQueue?.({ metaDb: opts.metaDb }),
    traceSummaryMaterializationQueue: opts.adapters.createTraceSummaryMaterializationQueue?.({
      metaDb: opts.metaDb,
      metaSql: opts.metaSql,
    }),
  })),
}));

vi.mock('@provon/api/deployments/otlp', () => ({
  createOtlpDeployment: otlpAssemblyMock.createOtlpDeployment,
}));
vi.mock('@provon/api/deployments/otlp-adapters', () => ({
  createMetaStoreOtlpDeploymentAdapters: otlpAssemblyMock.createMetaStoreOtlpDeploymentAdapters,
}));
vi.mock('../platform/d1/sql-executor.js', () => ({
  createRequiredD1SqlExecutor: vi.fn(() => ({})),
}));
vi.mock('../platform/d1/meta-db.js', () => ({
  createWorkerMetaDb: vi.fn(() => ({})),
}));
vi.mock('../telemetry/assembly.js', () => ({
  createWorkerObservabilityServices: vi.fn(() => ({
    traceStore: {},
    logStore: {},
    metricStore: {},
    summaryQueryService: {},
  })),
  workerEnabledOtlpSignals: vi.fn((env: Record<string, unknown>) =>
    env.PROVON_TELEMETRY_WAREHOUSE_EXECUTOR ? ['traces'] : [],
  ),
  workerTraceSummaryMaterializationEnabled: vi.fn(
    (env: Record<string, unknown>) =>
      (env.PROVON_TELEMETRY_QUERY_SOURCE ?? 'summaries') === 'summaries' &&
      Boolean(env.PROVON_TELEMETRY_WAREHOUSE_EXECUTOR),
  ),
}));
vi.mock('@provon/observability/otlp/protobuf', () => ({
  createOtlpProtobufDecoders: vi.fn(() => ({})),
}));

describe('getOtlpRuntime telemetry summary materialization queue', () => {
  it('creates a Cloudflare summary materialization queue when PROVON_TELEMETRY_SUMMARY_QUEUE is bound', async () => {
    const summaryBinding = { send: vi.fn(async () => undefined) };

    const runtime = await getOtlpRuntime({
      ...workerConfigEnv(),
      PROVON_TELEMETRY_SUMMARY_QUEUE: summaryBinding,
    });

    expect(runtime.traceSummaryMaterializationQueue).toBeInstanceOf(
      CloudflareTraceSummaryMaterializationQueue,
    );

    await runtime.traceSummaryMaterializationQueue?.requestTraceSummaryMaterialization(
      TEST_PROJECT_ID,
      ['trace_1'],
    );

    expect(summaryBinding.send).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_1'],
      }),
      { delaySeconds: 2 },
    );
  });

  it('omits the summary materialization queue when append-only span reads are explicitly configured', async () => {
    const runtime = await getOtlpRuntime({
      ...workerConfigEnv(),
      PROVON_BASIN_SQL_BUCKET: 'telemetry-no-summary',
      PROVON_TELEMETRY_QUERY_SOURCE: 'append-only-spans',
    });

    expect(runtime.traceSummaryMaterializationQueue).toBeUndefined();
  });

  it('rejects default summary reads without a telemetry summary queue binding', async () => {
    const { PROVON_TELEMETRY_SUMMARY_QUEUE: _queue, ...env } = workerConfigEnv();
    await expect(
      getOtlpRuntime({
        ...env,
        PROVON_BASIN_SQL_BUCKET: 'telemetry-missing-summary-queue',
      } as OtlpEnv),
    ).rejects.toThrow(/requires PROVON_TELEMETRY_SUMMARY_QUEUE/);
  });

  it('passes only the traces OTLP signal when the telemetry warehouse executor is configured', async () => {
    await getOtlpRuntime({
      ...workerConfigEnv(),
      PROVON_BASIN_SQL_BUCKET: 'telemetry-signals',
      PROVON_TELEMETRY_SUMMARY_QUEUE: { send: vi.fn(async () => undefined) },
    });

    const opts = otlpAssemblyMock.createOtlpDeployment.mock.calls.at(-1)?.[0];
    expect(opts.enabledOtlpSignals).toEqual(['traces']);
  });
});

function workerConfigEnv(): OtlpEnv {
  return {
    PROVON_VERSION: 'test',
    PROVON_META_DB: {} as D1Database,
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
    PROVON_OTLP_FLUSH_MAX_ROWS: '100',
    PROVON_OTLP_MAX_PENDING_JOBS: '100',
    PROVON_INGEST_QUEUE: { send: vi.fn(async () => undefined) },
    PROVON_TELEMETRY_SUMMARY_QUEUE: { send: vi.fn(async () => undefined) },
    PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: { fetch: vi.fn(async () => Response.json({ ok: true })) },
  };
}
