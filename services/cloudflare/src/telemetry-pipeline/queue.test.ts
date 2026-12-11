import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { IngestJob } from '@provon/observability/ingest/queue';
import { CloudflareIngestQueue } from '../platform/queues/ingest-queue.js';
import { queueBatch, queueMessage } from '../platform/queues/__mocks__/queue-message.js';
import { CloudflareTraceSummaryMaterializationQueue } from '../platform/queues/trace-summary-materialization-queue.js';
import type { TelemetryPipelineEnv } from '../env.js';
import { handleTelemetryPipelineQueue } from './queue.js';
const PROVON_GATEWAY_TELEMETRY_QUEUE_NAME = 'test-gateway-events';
const PROVON_INGEST_QUEUE_NAME = 'test-otlp-ingest';
const PROVON_TELEMETRY_SUMMARY_QUEUE_NAME = 'test-summary-events';
const queueNames = JSON.stringify({
  ingest: PROVON_INGEST_QUEUE_NAME,
  'gateway-telemetry': PROVON_GATEWAY_TELEMETRY_QUEUE_NAME,
  'telemetry-summary': PROVON_TELEMETRY_SUMMARY_QUEUE_NAME,
});

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const runtimeMock = vi.hoisted(() => ({
  getTelemetryPipelineRuntime: vi.fn(),
}));
const materializeMock = vi.hoisted(() => ({
  drainTraceSummaryMaterialization: vi.fn(async () => undefined),
}));
const gatewayTelemetryWriterMock = vi.hoisted(() => ({
  writeGatewayTelemetryFromQueue: vi.fn(async () => undefined),
}));
const ingestWorkerMock = vi.hoisted(() => ({
  constructorArgs: [] as unknown[],
  tick: vi.fn(async () => ({ claimed: 1, succeeded: 1, failed: 0 })),
}));

vi.mock('./composition.js', () => runtimeMock);
vi.mock('./trace-summary/materialize.js', () => materializeMock);
vi.mock('./gateway-telemetry/writer.js', () => gatewayTelemetryWriterMock);
vi.mock('@provon/api/observability/ingest-worker', () => ({
  IngestWorker: class MockIngestWorker {
    constructor(opts: unknown) {
      ingestWorkerMock.constructorArgs.push(opts);
    }

    tick = ingestWorkerMock.tick;
  },
}));

describe('handleTelemetryPipelineQueue deployment routing', () => {
  it('rejects missing configuration and unknown queues before touching a message', async () => {
    const message = queueMessage(ingestJob());
    const batch = queueBatch('not-a-configured-queue', [message]);
    expect(() =>
      handleTelemetryPipelineQueue(batch, {
        ...workerConfigEnv(),
        PROVON_TELEMETRY_QUEUE_NAMES: undefined,
      }),
    ).toThrow('PROVON_TELEMETRY_QUEUE_NAMES');
    expect(() => handleTelemetryPipelineQueue(batch, workerConfigEnv())).toThrow(
      'Unknown Cloudflare queue',
    );
    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).not.toHaveBeenCalled();
  });
});

describe('handleTelemetryPipelineQueue gateway telemetry', () => {
  beforeEach(() => {
    runtimeMock.getTelemetryPipelineRuntime.mockReset();
    gatewayTelemetryWriterMock.writeGatewayTelemetryFromQueue.mockClear();
    ingestWorkerMock.constructorArgs = [];
    ingestWorkerMock.tick.mockClear();
  });

  it('acks gateway telemetry messages after writing them through the queue consumer writer', async () => {
    const message = queueMessage(gatewayTelemetryQueueMessage());
    const env = workerConfigEnv();

    await handleTelemetryPipelineQueue(
      queueBatch(PROVON_GATEWAY_TELEMETRY_QUEUE_NAME, [message]),
      env,
    );

    expect(gatewayTelemetryWriterMock.writeGatewayTelemetryFromQueue).toHaveBeenCalledWith(
      env,
      message.body,
    );
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(runtimeMock.getTelemetryPipelineRuntime).not.toHaveBeenCalled();
  });

  it('retries gateway telemetry messages when writing fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    gatewayTelemetryWriterMock.writeGatewayTelemetryFromQueue.mockRejectedValueOnce(
      new Error('pipeline unavailable'),
    );
    const message = { ...queueMessage(gatewayTelemetryQueueMessage()), attempts: 3 };

    await handleTelemetryPipelineQueue(
      queueBatch(PROVON_GATEWAY_TELEMETRY_QUEUE_NAME, [message]),
      workerConfigEnv(),
    );

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 4 });
    consoleError.mockRestore();
  });

  it('handles gateway telemetry and OTLP ingest through isolated queues', async () => {
    const protobufDecoders = { traces: vi.fn() };
    const runtime = {
      stores: {},
      ingestQueue: new CloudflareIngestQueue({ binding: { send: vi.fn() } }),
      otlpProtobufDecoders: protobufDecoders,
    };
    runtimeMock.getTelemetryPipelineRuntime.mockResolvedValue(runtime);
    const gatewayMessage = queueMessage(gatewayTelemetryQueueMessage());
    const ingestMessage = queueMessage(ingestJob());
    const env = workerConfigEnv();

    await handleTelemetryPipelineQueue(
      queueBatch(PROVON_GATEWAY_TELEMETRY_QUEUE_NAME, [gatewayMessage]),
      env,
    );
    await handleTelemetryPipelineQueue(queueBatch(PROVON_INGEST_QUEUE_NAME, [ingestMessage]), env);

    expect(gatewayTelemetryWriterMock.writeGatewayTelemetryFromQueue).toHaveBeenCalledWith(
      env,
      gatewayMessage.body,
    );
    expect(gatewayMessage.ack).toHaveBeenCalledOnce();
    expect(ingestWorkerMock.tick).toHaveBeenCalledOnce();
    expect(ingestWorkerMock.constructorArgs[0]).toMatchObject({
      protobufDecoders,
    });
  });
});

describe('handleTelemetryPipelineQueue OTLP ingest', () => {
  beforeEach(() => {
    runtimeMock.getTelemetryPipelineRuntime.mockReset();
    ingestWorkerMock.constructorArgs = [];
    ingestWorkerMock.tick.mockClear();
  });

  it('passes runtime protobuf decoders to the ingest worker', async () => {
    const protobufDecoders = { traces: vi.fn() };
    const runtime = {
      stores: {},
      ingestQueue: new CloudflareIngestQueue({ binding: { send: vi.fn() } }),
      otlpProtobufDecoders: protobufDecoders,
    };
    runtimeMock.getTelemetryPipelineRuntime.mockResolvedValue(runtime);

    await handleTelemetryPipelineQueue(
      queueBatch(PROVON_INGEST_QUEUE_NAME, [queueMessage(ingestJob())]),
      workerConfigEnv(),
    );

    expect(ingestWorkerMock.tick).toHaveBeenCalledOnce();
    expect(materializeMock.drainTraceSummaryMaterialization).not.toHaveBeenCalled();
    expect(ingestWorkerMock.constructorArgs[0]).toMatchObject({
      protobufDecoders,
      maxBatchBytes: 2048,
      maxJobBytes: 1024,
    });
  });

  it('passes the summary materialization queue to the ingest worker', async () => {
    const traceSummaryMaterializationQueue = new CloudflareTraceSummaryMaterializationQueue({
      binding: { send: vi.fn(async () => undefined) },
    });
    const runtime = {
      stores: {},
      ingestQueue: new CloudflareIngestQueue({ binding: { send: vi.fn() } }),
      traceSummaryMaterializationQueue,
    };
    runtimeMock.getTelemetryPipelineRuntime.mockResolvedValue(runtime);

    await handleTelemetryPipelineQueue(
      queueBatch(PROVON_INGEST_QUEUE_NAME, [queueMessage(ingestJob())]),
      workerConfigEnv(),
    );

    expect(ingestWorkerMock.tick).toHaveBeenCalledOnce();
    expect(materializeMock.drainTraceSummaryMaterialization).not.toHaveBeenCalled();
    expect(ingestWorkerMock.constructorArgs[0]).toMatchObject({
      traceSummaryMaterializationQueue,
    });
  });

  it('enqueues dirty traces when Worker summary materialization is configured', async () => {
    const projectTraceSummaries = vi.fn(async () => ({ traceSummaries: [] }));
    const appendTraceSummaries = vi.fn(async () => undefined);
    const sendSummaryMessage = vi.fn(async () => undefined);
    const runtime = {
      stores: {},
      ingestQueue: new CloudflareIngestQueue({ binding: { send: vi.fn() } }),
      traceSummaryMaterializationQueue: new CloudflareTraceSummaryMaterializationQueue({
        binding: { send: sendSummaryMessage },
      }),
      traceSummaryMaterialization: {
        projector: { projectTraceSummaries },
        appender: { appendTraceSummaries },
        views: ['trace_summaries'],
      },
    };
    runtimeMock.getTelemetryPipelineRuntime.mockResolvedValue(runtime);

    await handleTelemetryPipelineQueue(
      queueBatch(PROVON_INGEST_QUEUE_NAME, [queueMessage(ingestJob())]),
      workerConfigEnv(),
    );

    const queue = (
      ingestWorkerMock.constructorArgs[0] as {
        traceSummaryMaterializationQueue?: {
          requestTraceSummaryMaterialization(
            projectId: typeof TEST_PROJECT_ID,
            targets: Array<{ traceId: string }>,
          ): Promise<void>;
        };
      }
    ).traceSummaryMaterializationQueue;
    await queue?.requestTraceSummaryMaterialization(TEST_PROJECT_ID, [{ traceId: 'trace_1' }]);

    expect(sendSummaryMessage).toHaveBeenCalledWith(
      {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_1'],
        createdAtMs: expect.any(Number),
      },
      { delaySeconds: 2 },
    );
    expect(projectTraceSummaries).not.toHaveBeenCalled();
    expect(appendTraceSummaries).not.toHaveBeenCalled();
  });
});

describe('handleTelemetryPipelineQueue telemetry summary materialization', () => {
  beforeEach(() => {
    runtimeMock.getTelemetryPipelineRuntime.mockReset();
    materializeMock.drainTraceSummaryMaterialization.mockClear();
  });

  it('rejects summary messages when the runtime has no configured summary materializer', async () => {
    runtimeMock.getTelemetryPipelineRuntime.mockResolvedValue({
      stores: {},
    });
    const message = queueMessage({
      kind: 'telemetry.summary_materialization',
      projectId: 'project_1',
      traceIds: ['trace_1'],
      createdAtMs: 1,
    });

    await expect(
      handleTelemetryPipelineQueue(
        queueBatch(PROVON_TELEMETRY_SUMMARY_QUEUE_NAME, [message]),
        workerConfigEnv(),
      ),
    ).rejects.toThrow(/without a configured materialization runtime/);

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).not.toHaveBeenCalled();
    expect(materializeMock.drainTraceSummaryMaterialization).not.toHaveBeenCalled();
  });

  it('consumes summary messages when a Cloudflare queue and summary materializer are configured', async () => {
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: { send: vi.fn(async () => undefined) },
    });
    const traceStore = {
      materializeSummariesForTraceIds: vi.fn(async () => undefined),
    };
    runtimeMock.getTelemetryPipelineRuntime.mockResolvedValue({
      stores: { traceStore },
      traceSummaryMaterializationQueue: queue,
    });
    const message = queueMessage({
      kind: 'telemetry.summary_materialization',
      projectId: 'project_1',
      traceIds: ['trace_1'],
      createdAtMs: 1,
    });

    await handleTelemetryPipelineQueue(
      queueBatch(PROVON_TELEMETRY_SUMMARY_QUEUE_NAME, [message]),
      workerConfigEnv(),
    );

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).not.toHaveBeenCalled();
    expect(materializeMock.drainTraceSummaryMaterialization).toHaveBeenCalledOnce();
    expect(materializeMock.drainTraceSummaryMaterialization).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ traceSummaryMaterializationQueue: queue }),
      expect.any(Object),
    );
  });

  it('consumes summary messages when Worker summary materialization wiring is configured', async () => {
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: { send: vi.fn(async () => undefined) },
    });
    runtimeMock.getTelemetryPipelineRuntime.mockResolvedValue({
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: {
        projector: { projectTraceSummaries: vi.fn() },
        appender: { appendTraceSummaries: vi.fn() },
      },
    });
    const message = queueMessage({
      kind: 'telemetry.summary_materialization',
      projectId: 'project_1',
      traceIds: ['trace_1'],
      createdAtMs: 1,
    });

    await handleTelemetryPipelineQueue(
      queueBatch(PROVON_TELEMETRY_SUMMARY_QUEUE_NAME, [message]),
      workerConfigEnv(),
    );

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).not.toHaveBeenCalled();
    expect(materializeMock.drainTraceSummaryMaterialization).toHaveBeenCalledOnce();
    expect(materializeMock.drainTraceSummaryMaterialization).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ traceSummaryMaterialization: expect.any(Object) }),
      expect.any(Object),
    );
  });

  it('propagates a summary drain rejection so un-acked messages remain redeliverable', async () => {
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: { send: vi.fn(async () => undefined) },
    });
    runtimeMock.getTelemetryPipelineRuntime.mockResolvedValue({
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: {
        projector: { projectTraceSummaries: vi.fn() },
        appender: { appendTraceSummaries: vi.fn() },
      },
    });
    materializeMock.drainTraceSummaryMaterialization.mockRejectedValueOnce(
      new Error('DLQ unavailable'),
    );
    const message = queueMessage({
      kind: 'telemetry.summary_materialization',
      projectId: 'project_1',
      traceIds: ['trace_1'],
      createdAtMs: 1,
    });

    await expect(
      handleTelemetryPipelineQueue(
        queueBatch(PROVON_TELEMETRY_SUMMARY_QUEUE_NAME, [message]),
        workerConfigEnv(),
      ),
    ).rejects.toThrow('DLQ unavailable');

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).not.toHaveBeenCalled();
  });
});

function ingestJob(): IngestJob {
  return {
    id: 'ing_1',
    organizationId: 'org_1',
    projectId: 'project_1',
    signal: 'traces',
    payloadFormat: 'otlp_http_protobuf_v1',
    contentType: 'application/x-protobuf',
    contentEncoding: 'identity',
    blobKey: 'otlp-staging/projects/project_1/2026/01/01/traces/ing_1.pb',
    payloadContentHash: 'sha_1',
    idempotencyKey: 'project_1:traces:sha_1',
    sizeBytes: 1,
    createdAtMs: 1,
  };
}

function gatewayTelemetryQueueMessage() {
  return {
    kind: 'gateway.telemetry.write',
    schemaVersion: 2,
    origin: 'gateway',
    organizationId: TEST_ORGANIZATION_ID,
    projectId: TEST_PROJECT_ID,
    traceId: 'req_queue',
    startedAtMs: 1000,
    endedAtMs: 1010,
    staging: {
      blobKey: `gateway-telemetry-staging/projects/${TEST_PROJECT_ID}/1970/01/01/req_queue.json`,
      sizeBytes: 100,
      payloadContentHash: 'hash_1',
    },
    createdAtMs: 1,
  };
}

function workerConfigEnv(): TelemetryPipelineEnv {
  return {
    PROVON_TELEMETRY_QUEUE_NAMES: queueNames,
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
    PROVON_GATEWAY_RUNTIME: {
      fetch: vi.fn(async () => Response.json({})),
    },
    PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: {
      fetch: vi.fn(async () => Response.json({ ok: true })),
    },
  };
}
