import { describe, expect, it, vi } from 'vitest';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { CloudflareTraceSummaryMaterializationQueue } from './queues/trace-summary-materialization-queue.js';
import { createWorkerRuntimeAdapters, type WorkerRuntimeBindings } from './runtime-adapters.js';
import type { BasinSqlTelemetryConfig } from '../config/worker-config.js';

vi.mock('cloudflare:email', () => ({
  EmailMessage: class EmailMessage {},
}));

describe('createWorkerRuntimeAdapters telemetry summary materialization queue', () => {
  it('does not create a summary materialization queue unless explicitly enabled', () => {
    const adapters = createWorkerRuntimeAdapters(
      {
        PROVON_AUTH_SECRET: 'secret',
        PROVON_TELEMETRY_SUMMARY_QUEUE: { send: vi.fn(async () => undefined) },
      },
      { telemetryBackend: telemetryBackend() },
    );

    expect(createSummaryQueue(adapters)).toBeUndefined();
  });

  it('creates a summary materialization queue when the runtime has a summary materializer', () => {
    const adapters = createWorkerRuntimeAdapters(
      {
        PROVON_AUTH_SECRET: 'secret',
        PROVON_TELEMETRY_SUMMARY_QUEUE: { send: vi.fn(async () => undefined) },
      },
      {
        telemetryBackend: telemetryBackend(),
        enableTraceSummaryMaterializationQueue: true,
      },
    );

    expect(createSummaryQueue(adapters)).toBeInstanceOf(CloudflareTraceSummaryMaterializationQueue);
  });
});

describe('runtime adapters neutral Gateway usage wiring in workerd', () => {
  it('does not expose a commercial credit ledger factory', () => {
    const bindings: WorkerRuntimeBindings = { PROVON_AUTH_SECRET: 'worker-test-secret' };
    const telemetryBackend: BasinSqlTelemetryConfig = {
      kind: 'cloudflare-basin-sql',
      accountId: 'test-account-id',
      bucketName: 'test-telemetry-bucket',
      namespace: 'test-telemetry-namespace',
      apiToken: 'test-telemetry-token',
      spansTable: 'spans_test',
      logsTable: 'logs_test',
      metricsTable: 'metrics_test',
    };

    const adapters = createWorkerRuntimeAdapters(bindings, { telemetryBackend });

    // The neutral worker wiring does not register a commercial credit ledger
    // factory; absence is pinned via own-property membership rather than a type
    // cast, because that factory is not part of the public adapter interface.
    expect(Object.prototype.hasOwnProperty.call(adapters, 'createGatewayModelCreditLedger')).toBe(
      false,
    );
  });
});

function createSummaryQueue(adapters: ReturnType<typeof createWorkerRuntimeAdapters>) {
  return adapters.createTraceSummaryMaterializationQueue?.({
    metaDb: {},
    metaSql: {} as SqlExecutor,
  });
}

function telemetryBackend() {
  return {
    kind: 'cloudflare-basin-sql' as const,
    accountId: 'account',
    bucketName: 'bucket',
    namespace: 'default',
    apiToken: 'token',
    spansTable: 'spans',
    logsTable: 'logs',
    metricsTable: 'metrics',
  };
}
