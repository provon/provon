import { TelemetryMeteringRecorder } from '../bindings/telemetry-metering.js';
import { describe, expect, it, vi } from 'vitest';
import type { OTelLogRecord, OTelMetricPoint, OTelSpan } from '@provon/telemetry-schema';
import type { BlobBody } from '@provon/observability/blob-store';
import type { ProjectActivationStore } from '@provon/tenancy/workspace-store';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import type { TraceStore, PreparedSpanWrite } from '@provon/observability/trace/store';
import type { TelemetryAppendOptions } from '@provon/observability/telemetry-append';
import type {
  TraceSummaryMaterializationInput,
  TraceSummaryMaterializationJob,
  TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';
import {
  IngestWorker,
  type IngestWorkerMetrics,
  type IngestWorkerRejectedRecords,
} from './ingest-worker.js';
import type {
  ClaimedIngestJob,
  IngestDeadLetterJob,
  IngestJob,
  IngestQueue,
} from '@provon/observability/ingest/queue';

const ORGANIZATION_ID = 'org_test';
const PROJECT_ID = 'project_test';

type IngestBlobPutInput = { key: string; body: BlobBody } & Record<string, unknown>;

function recordingBlobStore() {
  const writes = new Map<string, BlobBody>();
  const readKeys: string[] = [];
  const deletedBatches: string[][] = [];
  const put = vi.fn(async (input: IngestBlobPutInput) => {
    writes.set(input.key, input.body);
    return {
      key: input.key,
      sizeBytes:
        typeof input.body === 'string'
          ? new TextEncoder().encode(input.body).byteLength
          : input.body.byteLength,
      contentHash: 'stub-content-hash',
    };
  });
  const get = vi.fn(async (key: string) => {
    readKeys.push(key);
    return writes.get(key) ?? null;
  });
  const deleteMany = vi.fn(async (keys: readonly string[]) => {
    deletedBatches.push([...keys]);
    for (const key of keys) writes.delete(key);
  });
  const del = vi.fn(async (key: string) => {
    writes.delete(key);
  });
  return {
    store: { put, get, deleteMany, delete: del },
    put,
    get,
    deleteMany,
    readKeys,
    deletedBatches,
  };
}

/**
 * Blob store whose `get` calls block on a barrier that releases once
 * `gateAt` fetches are in flight. Lets tests assert decode concurrency
 * deterministically without real latency or timers.
 */
function gatedBlobStore(bodies: ReadonlyMap<string, string>, gateAt: number) {
  let inFlight = 0;
  let peak = 0;
  let started = 0;
  let releaseGate: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const get = vi.fn(async (key: string): Promise<BlobBody | null> => {
    inFlight += 1;
    started += 1;
    peak = Math.max(peak, inFlight);
    if (started === gateAt) releaseGate();
    await gate;
    inFlight -= 1;
    return bodies.get(key) ?? null;
  });
  return {
    get,
    get peakConcurrentGets() {
      return peak;
    },
    store: {
      get,
      delete: vi.fn(async () => undefined),
      deleteMany: vi.fn(async () => undefined),
    },
  };
}

describe('IngestWorker', () => {
  it('reports rejected OTLP records while acking and flushing valid records', async () => {
    const { store: blobStore } = recordingBlobStore();
    const body = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              // A customer-chosen scope name is not a trustworthy usage-attribution signal.
              scope: { name: 'provon.diagnostics' },
              spans: [
                {
                  spanId: 'missing-trace-id',
                  name: 'bad',
                  startTimeUnixNano: 0,
                  endTimeUnixNano: 1,
                },
                {
                  traceId: 'trace-1',
                  spanId: 'span-1',
                  name: 'ok',
                  startTimeUnixNano: 0,
                  endTimeUnixNano: 1,
                },
              ],
            },
          ],
        },
      ],
    });
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/job-1.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body,
      createdAt: 1,
    });

    const job = ingestJob({ id: 'job-1', blobKey: 'payloads/job-1.json' });
    const queue = new SingleJobQueue(job);
    const traceStore = new CapturingTraceStore();
    const metrics: IngestWorkerMetrics[] = [];
    const rejected: IngestWorkerRejectedRecords[] = [];

    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore,
      telemetryMetering: new TelemetryMeteringRecorder({ commit } as never),
      now: () => 10,
      onMetrics: (event) => metrics.push(event),
      onRejectedRecords: (event) => rejected.push(event),
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(queue.acked).toEqual(['job-1']);
    expect(queue.nacked).toEqual([]);
    expect(commit).toHaveBeenCalled();
    expect(commit).toHaveBeenCalledWith(
      expect.objectContaining({
        facts: expect.arrayContaining([
          expect.objectContaining({
            organizationId: ORGANIZATION_ID,
            projectId: PROJECT_ID,
            meter: 'telemetry_records',
            usageUnits: 1,
            // neutral audit row stamped by the recorder clock after the append;
            // billing period itself is owned by the wallet adapter.
            occurredAt: 1,
          }),
        ]),
      }),
    );
    expect(traceStore.spans.map((record) => record.enrichedSpan.span_id)).toEqual(['span-1']);
    expect(rejected).toEqual([
      expect.objectContaining({
        jobId: 'job-1',
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        signal: 'traces',
        acceptedRecords: 1,
        rejectedRecords: 1,
        firstRejectedIndex: 0,
      }),
    ]);
    expect(metrics.at(-1)).toMatchObject({
      claimed: 1,
      succeeded: 1,
      failed: 0,
      totalRecords: 1,
      rejectedRecords: 1,
      jobsWithRejectedRecords: 1,
    });
  });

  it('grants storage byte-days for accepted spans under a finite retention policy', async () => {
    const { store: blobStore } = recordingBlobStore();
    const body = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 'trace-storage',
                  spanId: 'span-storage',
                  name: 'stored',
                  startTimeUnixNano: 0,
                  endTimeUnixNano: 1,
                },
              ],
            },
          ],
        },
      ],
    });
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/job-storage.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body,
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'job-storage', blobKey: 'payloads/job-storage.json' }),
    );
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const resolveWindow = vi.fn(() => 90 * 24 * 60 * 60 * 1000);
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore: new CapturingTraceStore(),
      telemetryMetering: new TelemetryMeteringRecorder({ commit } as never),
      retentionPolicy: { resolveTelemetryRetentionWindowMs: resolveWindow },
      now: () => 10,
    });

    await worker.tick();

    expect(resolveWindow).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORGANIZATION_ID, category: 'spans' }),
    );
    const facts = commit.mock.calls.flatMap((call) => call[0]!.facts);
    const storageFacts = facts.filter(
      (fact) => (fact as { meter?: string }).meter === 'storage_byte_days',
    ) as Array<{ usageUnits: number; meteredObjectId: string }>;
    expect(storageFacts).toHaveLength(1);
    expect(storageFacts[0]!.usageUnits).toBeGreaterThan(0);
    expect(storageFacts[0]!.usageUnits % 90).toBe(0); // logical bytes x whole days
    expect(storageFacts[0]!.meteredObjectId).toContain('span-storage');
  });

  it('emits no storage facts when the retention policy keeps data indefinitely', async () => {
    const { store: blobStore } = recordingBlobStore();
    const body = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 'trace-indefinite',
                  spanId: 'span-indefinite',
                  name: 'stored',
                  startTimeUnixNano: 0,
                  endTimeUnixNano: 1,
                },
              ],
            },
          ],
        },
      ],
    });
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/job-indefinite.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body,
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'job-indefinite', blobKey: 'payloads/job-indefinite.json' }),
    );
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore: new CapturingTraceStore(),
      telemetryMetering: new TelemetryMeteringRecorder({ commit } as never),
      // Community policy: an undefined window means "keep forever", so no
      // write-time storage grant; the count fact is unaffected.
      retentionPolicy: { resolveTelemetryRetentionWindowMs: () => undefined },
      now: () => 10,
    });

    await worker.tick();

    const facts = commit.mock.calls.flatMap((call) => call[0]!.facts);
    expect(facts.some((fact) => (fact as { meter?: string }).meter === 'storage_byte_days')).toBe(
      false,
    );
    expect(facts.some((fact) => (fact as { meter?: string }).meter === 'telemetry_records')).toBe(
      true,
    );
  });

  it('externalizes traces in bounded batches while appending the whole flush group once', async () => {
    const { store: blobStore } = recordingBlobStore();
    const body = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: Array.from({ length: 101 }, (_value, index) => ({
                traceId: 'trace-batched',
                spanId: `span-${index}`,
                name: `span ${index}`,
                startTimeUnixNano: index,
                endTimeUnixNano: index + 1,
              })),
            },
          ],
        },
      ],
    });
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/job-2.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body,
      createdAt: 1,
    });

    const queue = new SingleJobQueue(ingestJob({ id: 'job-2', blobKey: 'payloads/job-2.json' }));
    const traceStore = new CapturingTraceStore();
    const summaryQueue = new CapturingSummaryQueue();
    const activationStore = new CapturingProjectActivationStore();
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore,
      traceSummaryMaterializationQueue: summaryQueue,
      projectActivationStore: activationStore,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(traceStore.appendSizes).toEqual([101]);
    expect(traceStore.spans).toHaveLength(101);
    expect(activationStore.activations).toEqual([{ projectId: PROJECT_ID, activatedAt: 10 }]);
    expect(summaryQueue.targets).toEqual([{ traceId: 'trace-batched', eventDate: '1970-01-01' }]);
    expect(traceStore.appendOptions).toEqual([
      {
        sources: [
          {
            jobId: 'job-2',
            idempotencyKey: 'idempotency-key',
            firstRecordIndex: 0,
            recordCount: 101,
          },
        ],
      },
    ]);
  });

  it('nacks raw ingest jobs when summary dirty enqueue fails after append', async () => {
    const { store: blobStore } = recordingBlobStore();
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/summary-fails.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: otlpTraceBody('trace-summary-fails', 'span-summary-fails'),
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'summary-fails', blobKey: 'payloads/summary-fails.json' }),
    );
    const traceStore = new CapturingTraceStore();
    const errors: string[] = [];
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore,
      traceSummaryMaterializationQueue: new FailingSummaryQueue(),
      now: () => 10,
      onError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 0, failed: 1 });
    expect(queue.acked).toEqual([]);
    expect(queue.nacked).toEqual(['summary-fails']);
    expect(traceStore.spans).toHaveLength(1);
    expect(errors).toEqual(['summary enqueue failed']);
  });

  it('incrementally flushes one ingest job with stable source segments', async () => {
    const { store: blobStore } = recordingBlobStore();
    const body = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: Array.from({ length: 151 }, (_value, index) => ({
                traceId: `trace-${index}`,
                spanId: `span-${index}`,
                name: `span ${index}`,
                startTimeUnixNano: index,
                endTimeUnixNano: index + 1,
              })),
            },
          ],
        },
      ],
    });
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/job-flush-rows.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body,
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'job-flush-rows', blobKey: 'payloads/job-flush-rows.json' }),
    );
    const traceStore = new CapturingTraceStore();
    const summaryQueue = new CapturingSummaryQueue();
    const activationStore = new CapturingProjectActivationStore();
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore,
      traceSummaryMaterializationQueue: summaryQueue,
      projectActivationStore: activationStore,
      flushMaxRows: 75,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(traceStore.appendSizes).toEqual([75, 75, 1]);
    expect(traceStore.spans).toHaveLength(151);
    expect(activationStore.activations).toEqual([
      { projectId: PROJECT_ID, activatedAt: 10 },
      { projectId: PROJECT_ID, activatedAt: 10 },
      { projectId: PROJECT_ID, activatedAt: 10 },
    ]);
    expect(traceStore.appendOptions).toEqual([
      {
        sources: [
          {
            jobId: 'job-flush-rows',
            idempotencyKey: 'idempotency-key',
            firstRecordIndex: 0,
            recordCount: 75,
          },
        ],
      },
      {
        sources: [
          {
            jobId: 'job-flush-rows',
            idempotencyKey: 'idempotency-key',
            firstRecordIndex: 75,
            recordCount: 75,
          },
        ],
      },
      {
        sources: [
          {
            jobId: 'job-flush-rows',
            idempotencyKey: 'idempotency-key',
            firstRecordIndex: 150,
            recordCount: 1,
          },
        ],
      },
    ]);
    expect(summaryQueue.targets).toEqual(
      Array.from({ length: 151 }, (_value, index) => ({
        traceId: `trace-${index}`,
        eventDate: '1970-01-01',
      })),
    );
  });

  it('keeps source segments stable across adjacent jobs while batching completion', async () => {
    const blobRecording = recordingBlobStore();
    const blobStore = blobRecording.store;
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/job-a.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: Array.from({ length: 2 }, (_value, index) => ({
                  traceId: `trace-a-${index}`,
                  spanId: `span-a-${index}`,
                  name: `span a ${index}`,
                  startTimeUnixNano: index,
                  endTimeUnixNano: index + 1,
                })),
              },
            ],
          },
        ],
      }),
      createdAt: 1,
    });
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/job-b.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: otlpTraceBody('trace-b', 'span-b'),
      createdAt: 1,
    });

    const queue = new MultiJobQueue([
      ingestJob({ id: 'job-a', blobKey: 'payloads/job-a.json' }),
      ingestJob({
        id: 'job-b',
        blobKey: 'payloads/job-b.json',
        idempotencyKey: 'idempotency-key-b',
      }),
    ]);
    const traceStore = new CapturingTraceStore();
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore,
      flushMaxRows: 3,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 2, succeeded: 2, failed: 0 });
    expect(traceStore.appendSizes).toEqual([3]);
    expect(traceStore.appendOptions).toEqual([
      {
        sources: [
          {
            jobId: 'job-a',
            idempotencyKey: 'idempotency-key',
            firstRecordIndex: 0,
            recordCount: 2,
          },
          {
            jobId: 'job-b',
            idempotencyKey: 'idempotency-key-b',
            firstRecordIndex: 0,
            recordCount: 1,
          },
        ],
      },
    ]);
    expect(queue.acked).toEqual(['job-a', 'job-b']);
    expect(queue.ackManyCalls).toEqual([['job-a', 'job-b']]);
    expect(queue.nacked).toEqual([]);
    expect(blobRecording.deletedBatches).toEqual([['payloads/job-a.json', 'payloads/job-b.json']]);
  });

  it('acks oversized jobs as invalid without reading or decoding the blob', async () => {
    const blobRecording = recordingBlobStore();
    const blobStore = blobRecording.store;
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/oversized.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: '{not valid json',
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'oversized', blobKey: 'payloads/oversized.json', sizeBytes: 20 }),
    );
    const traceStore = new CapturingTraceStore();
    const errors: string[] = [];
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore,
      maxJobBytes: 10,
      now: () => 10,
      onError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 0, failed: 1 });
    expect(queue.acked).toEqual(['oversized']);
    expect(queue.nacked).toEqual([]);
    expect(blobRecording.readKeys).toEqual([]);
    expect(traceStore.spans).toEqual([]);
    expect(errors).toEqual(['ingest job payload exceeds max job byte cap (20 > 10 bytes)']);
  });

  it('quarantines oversized claims through the optional invalid hook and retains its blob when configured', async () => {
    const blobRecording = recordingBlobStore();
    const blobStore = blobRecording.store;
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/oversized-quarantine.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: '{not valid json',
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({
        id: 'oversized-quarantine',
        blobKey: 'payloads/oversized-quarantine.json',
        sizeBytes: 20,
      }),
      { attempts: 1, maxAttempts: 3, retainsTerminalStagedPayload: true },
    );
    const invalidHooks: Array<{ id: string; reason: string; nowMs: number }> = [];
    const worker = new IngestWorker({
      queue,
      blobStore,
      maxJobBytes: 10,
      now: () => 10,
      onError: () => undefined,
      onInvalidClaim: (claim, reason, nowMs) => {
        invalidHooks.push({ id: claim.id, reason, nowMs });
      },
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 0, failed: 1 });
    expect(invalidHooks).toEqual([
      {
        id: 'oversized-quarantine',
        reason: expect.stringContaining('20 > 10'),
        nowMs: 10,
      },
    ]);
    expect(queue.deadLetterJobs).toEqual([
      { id: 'oversized-quarantine', error: expect.stringContaining('20 > 10') },
    ]);
    expect(queue.acked).toEqual(['oversized-quarantine']);
    expect(await blobStore.get('payloads/oversized-quarantine.json')).not.toBeNull();
    expect(blobRecording.deletedBatches).toEqual([]);
  });

  it('retries claimed jobs deferred by the per-tick payload byte cap', async () => {
    const blobRecording = recordingBlobStore();
    const blobStore = blobRecording.store;
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/job-1.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: otlpTraceBody('trace-1', 'span-1'),
      createdAt: 1,
    });
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/job-2.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: otlpTraceBody('trace-2', 'span-2'),
      createdAt: 1,
    });

    const queue = new MultiJobQueue([
      ingestJob({ id: 'job-1', blobKey: 'payloads/job-1.json', sizeBytes: 10 }),
      ingestJob({ id: 'job-2', blobKey: 'payloads/job-2.json', sizeBytes: 10 }),
    ]);
    const traceStore = new CapturingTraceStore();
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore,
      maxBatchBytes: 15,
      maxJobBytes: 1024,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(queue.acked).toEqual(['job-1']);
    expect(queue.deferred).toEqual(['job-2']);
    expect(queue.nacked).toEqual([]);
    expect(blobRecording.readKeys).toEqual(['payloads/job-1.json']);
    expect(traceStore.spans.map((record) => record.enrichedSpan.span_id)).toEqual(['span-1']);
  });

  it('keeps scanning after a claim overflows the byte cap so smaller later claims still run', async () => {
    const blobRecording = recordingBlobStore();
    const blobStore = blobRecording.store;
    for (const [suffix, trace] of [
      ['1', 'trace-1'],
      ['2', 'trace-2'],
      ['3', 'trace-3'],
    ] as const) {
      await blobStore.put({
        projectId: PROJECT_ID,
        key: `payloads/job-${suffix}.json`,
        objectKind: 'otlp_ingest_payload',
        contentType: 'application/json',
        body: otlpTraceBody(trace, `span-${suffix}`),
        createdAt: 1,
      });
    }

    // job-1 (8) + job-2 (8) overflows a 10-byte cap, but job-3 (2) still
    // fits beside job-1. The scanner must skip job-2 instead of parking
    // every later claim behind it.
    const queue = new MultiJobQueue([
      ingestJob({ id: 'job-1', blobKey: 'payloads/job-1.json', sizeBytes: 8 }),
      ingestJob({ id: 'job-2', blobKey: 'payloads/job-2.json', sizeBytes: 8 }),
      ingestJob({ id: 'job-3', blobKey: 'payloads/job-3.json', sizeBytes: 2 }),
    ]);
    const traceStore = new CapturingTraceStore();
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore,
      maxBatchBytes: 10,
      maxJobBytes: 1024,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 2, succeeded: 2, failed: 0 });
    expect(queue.acked).toEqual(['job-1', 'job-3']);
    expect(queue.deferred).toEqual(['job-2']);
    expect(queue.nacked).toEqual([]);
    expect(blobRecording.readKeys).toEqual(['payloads/job-1.json', 'payloads/job-3.json']);
    expect(traceStore.spans.map((record) => record.enrichedSpan.span_id)).toEqual([
      'span-1',
      'span-3',
    ]);
  });

  it('deletes the staged payload when a failed job reaches its final attempt', async () => {
    const { store: blobStore } = recordingBlobStore();
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/final-attempt.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: otlpTraceBody('trace-final', 'span-final'),
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'final-attempt', blobKey: 'payloads/final-attempt.json' }),
      { attempts: 3, maxAttempts: 3 },
    );
    const worker = new IngestWorker({
      queue,
      blobStore,
      now: () => 10,
      onError: () => undefined,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 0, failed: 1 });
    expect(queue.nacked).toEqual(['final-attempt']);
    expect(await blobStore.get('payloads/final-attempt.json')).toBeNull();
  });

  it('keeps the terminal blob when the queue claims durable replay retention', async () => {
    const { store: blobStore } = recordingBlobStore();
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/retained-terminal.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: otlpTraceBody('trace-retained', 'span-retained'),
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'retained-terminal', blobKey: 'payloads/retained-terminal.json' }),
      { attempts: 3, maxAttempts: 3, retainsTerminalStagedPayload: true },
    );
    const worker = new IngestWorker({
      queue,
      blobStore,
      now: () => 10,
      onError: () => undefined,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 0, failed: 1 });
    expect(queue.nacked).toEqual(['retained-terminal']);
    expect(queue.acked).toEqual([]);
    expect(await blobStore.get('payloads/retained-terminal.json')).not.toBeNull();
  });

  it('flushes decoded logs without constructing telemetry envelopes', async () => {
    const { store: blobStore } = recordingBlobStore();
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/logs.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: otlpLogBody(),
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'logs', signal: 'logs', blobKey: 'payloads/logs.json' }),
    );
    const logStore = new CapturingLogStore();
    const worker = new IngestWorker({
      queue,
      blobStore,
      logStore,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(queue.acked).toEqual(['logs']);
    expect(logStore.logs).toEqual([
      expect.objectContaining({
        trace_id: 'trace-log',
        span_id: 'span-log',
        time_ms: 1,
        observed_time_ms: 2,
        severity_text: 'INFO',
        body: 'hello',
      }),
    ]);
  });

  it('flushes decoded metrics without constructing telemetry envelopes', async () => {
    const { store: blobStore } = recordingBlobStore();
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/metrics.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: otlpMetricBody(),
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'metrics', signal: 'metrics', blobKey: 'payloads/metrics.json' }),
    );
    const metricStore = new CapturingMetricStore();
    const worker = new IngestWorker({
      queue,
      blobStore,
      metricStore,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(queue.acked).toEqual(['metrics']);
    expect(metricStore.metrics).toEqual([
      expect.objectContaining({
        metric_name: 'provon.metric.test',
        type: 'gauge',
        time_ms: 3,
        value: 42,
      }),
    ]);
  });

  it('decodes protobuf resources independently before one batched append', async () => {
    const { store: blobStore } = recordingBlobStore();
    const body = new Uint8Array([0x0a, 0x01, 0x01, 0x0a, 0x01, 0x02]);
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/resources.pb',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/x-protobuf',
      body,
      createdAt: 1,
    });
    const deserialize = vi.fn(async (frame: Uint8Array) => {
      const id = frame.at(-1);
      return {
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: `trace-${id}`,
                    spanId: `span-${id}`,
                    name: `span ${id}`,
                    startTimeUnixNano: 0,
                    endTimeUnixNano: 1,
                  },
                ],
              },
            ],
          },
        ],
      };
    });
    const queue = new SingleJobQueue(
      ingestJob({
        id: 'protobuf-resources',
        signal: 'traces',
        payloadFormat: 'otlp_http_protobuf_v1',
        contentType: 'application/x-protobuf',
        blobKey: 'payloads/resources.pb',
        sizeBytes: body.byteLength,
      }),
    );
    const traceStore = new CapturingTraceStore();
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore,
      protobufDecoders: { traces: deserialize },
    });

    await worker.tick();

    expect(deserialize).toHaveBeenCalledTimes(2);
    expect(traceStore.appendSizes).toEqual([2]);
    expect(traceStore.spans.map((span) => span.enrichedSpan.span_id)).toEqual(['span-1', 'span-2']);
  });

  it('fetches and decodes jobs concurrently while flushing serially in claim order', async () => {
    const jobCount = 4;
    const bodies = new Map<string, string>();
    const jobs: IngestJob[] = [];
    for (let index = 1; index <= jobCount; index += 1) {
      const key = `payloads/job-${index}.json`;
      bodies.set(key, otlpTraceBody(`trace-${index}`, `span-${index}`));
      jobs.push(ingestJob({ id: `job-${index}`, blobKey: key }));
    }

    const gated = gatedBlobStore(bodies, jobCount);
    const queue = new MultiJobQueue(jobs);
    const traceStore = new CapturingTraceStore();

    // Guardrail: store appends must never overlap even though decodes do.
    let activeAppends = 0;
    let appendPeak = 0;
    const originalAppend = traceStore.appendSpans.bind(traceStore);
    traceStore.appendSpans = async (projectId, spans, options) => {
      activeAppends += 1;
      appendPeak = Math.max(appendPeak, activeAppends);
      await Promise.resolve();
      await originalAppend(projectId, spans, options);
      activeAppends -= 1;
    };

    const worker = new IngestWorker({
      queue,
      blobStore: gated.store,
      traceStore,
      decodeConcurrency: jobCount,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: jobCount, succeeded: jobCount, failed: 0 });
    // All four blob fetches were in flight before any flush consumed them.
    expect(gated.peakConcurrentGets).toBe(jobCount);
    expect(gated.get.mock.calls.map((call) => call[0])).toEqual([
      'payloads/job-1.json',
      'payloads/job-2.json',
      'payloads/job-3.json',
      'payloads/job-4.json',
    ]);
    // One group, one serial append, sources in claim order.
    expect(appendPeak).toBe(1);
    expect(traceStore.appendSizes).toEqual([jobCount]);
    expect(traceStore.appendOptions[0]!.sources!.map((source) => source.jobId)).toEqual([
      'job-1',
      'job-2',
      'job-3',
      'job-4',
    ]);
    expect(traceStore.appendOptions[0]!.sources!.map((source) => source.recordCount)).toEqual([
      1, 1, 1, 1,
    ]);
    expect(queue.acked).toEqual(['job-1', 'job-2', 'job-3', 'job-4']);
  });

  it('caps concurrent blob fetches at decodeConcurrency', async () => {
    const bodies = new Map<string, string>();
    const jobs: IngestJob[] = [];
    for (let index = 1; index <= 4; index += 1) {
      const key = `payloads/cap-job-${index}.json`;
      bodies.set(key, otlpTraceBody(`trace-cap-${index}`, `span-cap-${index}`));
      jobs.push(ingestJob({ id: `cap-job-${index}`, blobKey: key }));
    }

    const gated = gatedBlobStore(bodies, 2);
    const queue = new MultiJobQueue(jobs);
    const worker = new IngestWorker({
      queue,
      blobStore: gated.store,
      traceStore: new CapturingTraceStore(),
      decodeConcurrency: 2,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 4, succeeded: 4, failed: 0 });
    expect(gated.peakConcurrentGets).toBe(2);
  });

  it('deduplicates summary dirty marks for one trace flushed across groups', async () => {
    const { store: blobStore } = recordingBlobStore();
    const body = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: Array.from({ length: 151 }, (_value, index) => ({
                traceId: 'hot-trace',
                spanId: `span-${index}`,
                name: `span ${index}`,
                startTimeUnixNano: index,
                endTimeUnixNano: index + 1,
              })),
            },
          ],
        },
      ],
    });
    await blobStore.put({
      projectId: PROJECT_ID,
      key: 'payloads/hot-trace.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body,
      createdAt: 1,
    });

    const queue = new SingleJobQueue(
      ingestJob({ id: 'hot-trace', blobKey: 'payloads/hot-trace.json' }),
    );
    const summaryQueue = new CapturingSummaryQueue();
    const requestSpy = vi.spyOn(summaryQueue, 'requestTraceSummaryMaterialization');
    const worker = new IngestWorker({
      queue,
      blobStore,
      traceStore: new CapturingTraceStore(),
      traceSummaryMaterializationQueue: summaryQueue,
      flushMaxRows: 75,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(summaryQueue.targets).toEqual([{ traceId: 'hot-trace', eventDate: '1970-01-01' }]);
  });

  it('renews claim leases while a tick outlives half the lock window', async () => {
    const recording = recordingBlobStore();
    await recording.store.put({
      projectId: PROJECT_ID,
      key: 'payloads/long-tick.json',
      objectKind: 'otlp_ingest_payload',
      contentType: 'application/json',
      body: otlpTraceBody('trace-long', 'span-long'),
      createdAt: 1,
    });

    const slowBlobStore = {
      put: vi.fn(async () => {
        throw new Error('unexpected put in slow blob store test');
      }),
      get: vi.fn(async (key: string) => {
        await new Promise((resolve) => setTimeout(resolve, 45));
        return recording.store.get(key);
      }),
      delete: vi.fn(async () => undefined),
      deleteMany: vi.fn(async () => undefined),
    };

    const queue = new MultiJobQueue([
      ingestJob({ id: 'long-tick', blobKey: 'payloads/long-tick.json' }),
    ]);
    const worker = new IngestWorker({
      queue,
      blobStore: slowBlobStore,
      traceStore: new CapturingTraceStore(),
      lockMs: 20,
      now: () => 10,
    });

    const result = await worker.tick();

    expect(result).toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(queue.renewCalls.length).toBeGreaterThanOrEqual(2);
    expect(queue.renewCalls[0]!).toEqual({ ids: ['long-tick'], lockMs: 20 });
    expect(queue.acked).toEqual(['long-tick']);
  });
});

function otlpTraceBody(traceId: string, spanId: string): string {
  return JSON.stringify({
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                traceId,
                spanId,
                name: spanId,
                startTimeUnixNano: 0,
                endTimeUnixNano: 1,
              },
            ],
          },
        ],
      },
    ],
  });
}

function otlpLogBody(): string {
  return JSON.stringify({
    resourceLogs: [
      {
        scopeLogs: [
          {
            logRecords: [
              {
                traceId: 'trace-log',
                spanId: 'span-log',
                timeUnixNano: '1000000',
                observedTimeUnixNano: '2000000',
                severityText: 'INFO',
                body: { stringValue: 'hello' },
              },
            ],
          },
        ],
      },
    ],
  });
}

function otlpMetricBody(): string {
  return JSON.stringify({
    resourceMetrics: [
      {
        scopeMetrics: [
          {
            metrics: [
              {
                name: 'provon.metric.test',
                gauge: {
                  dataPoints: [
                    {
                      timeUnixNano: '3000000',
                      asDouble: 42,
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  });
}

function ingestJob(overrides: Partial<IngestJob> = {}): IngestJob {
  return {
    id: 'job',
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    signal: 'traces',
    payloadFormat: 'otlp_http_json_v1',
    contentType: 'application/json',
    blobKey: 'payload.json',
    payloadContentHash: 'sha',
    idempotencyKey: 'idempotency-key',
    sizeBytes: 1,
    createdAtMs: 1,
    ...overrides,
  };
}

class SingleJobQueue implements IngestQueue {
  readonly acked: string[] = [];
  readonly deferred: string[] = [];
  readonly nacked: string[] = [];
  readonly deadLetterJobs: Array<{ id: string; error: string }> = [];
  readonly retainsTerminalStagedPayload: boolean;
  private claimed = false;

  constructor(
    private readonly job: IngestJob,
    private readonly claimOptions: {
      attempts: number;
      maxAttempts: number;
      retainsTerminalStagedPayload?: boolean;
    } = {
      attempts: 1,
      maxAttempts: 3,
    },
  ) {
    this.retainsTerminalStagedPayload = claimOptions.retainsTerminalStagedPayload ?? false;
  }

  async enqueue(): Promise<void> {}

  async claim(): Promise<ClaimedIngestJob[]> {
    if (this.claimed) return [];
    this.claimed = true;
    const { attempts, maxAttempts } = this.claimOptions;
    return [{ ...this.job, receipt: 'receipt', attempts, maxAttempts }];
  }

  async ack(claim: ClaimedIngestJob): Promise<void> {
    this.acked.push(claim.id);
  }

  async defer(claim: ClaimedIngestJob): Promise<void> {
    this.deferred.push(claim.id);
  }

  async nack(claim: ClaimedIngestJob): Promise<void> {
    this.nacked.push(claim.id);
  }

  async deadLetter(job: IngestDeadLetterJob): Promise<void> {
    this.deadLetterJobs.push({ id: job.id, error: job.error });
  }
}

class MultiJobQueue implements IngestQueue {
  readonly acked: string[] = [];
  readonly ackManyCalls: string[][] = [];
  readonly deferred: string[] = [];
  readonly nacked: string[] = [];
  readonly renewCalls: Array<{ ids: string[]; lockMs: number }> = [];
  private claimed = false;

  constructor(private readonly jobs: IngestJob[]) {}

  async enqueue(): Promise<void> {}

  async claim(): Promise<ClaimedIngestJob[]> {
    if (this.claimed) return [];
    this.claimed = true;
    return this.jobs.map((job) => ({ ...job, receipt: job.id, attempts: 1, maxAttempts: 3 }));
  }

  async ack(claim: ClaimedIngestJob): Promise<void> {
    this.acked.push(claim.id);
  }

  async ackMany(claims: readonly ClaimedIngestJob[]): Promise<void> {
    const ids = claims.map((claim) => claim.id);
    this.ackManyCalls.push(ids);
    this.acked.push(...ids);
  }

  async defer(claim: ClaimedIngestJob): Promise<void> {
    this.deferred.push(claim.id);
  }

  async renew(
    claims: readonly ClaimedIngestJob[],
    opts: { lockMs: number; nowMs?: number },
  ): Promise<void> {
    this.renewCalls.push({ ids: claims.map((claim) => claim.id), lockMs: opts.lockMs });
  }

  async nack(claim: ClaimedIngestJob): Promise<void> {
    this.nacked.push(claim.id);
  }
}

class CapturingTraceStore implements TraceStore {
  readonly spans: PreparedSpanWrite[] = [];
  readonly appendSizes: number[] = [];
  readonly appendOptions: Array<TelemetryAppendOptions | undefined> = [];

  async appendSpans(
    _ctx: string,
    spans: PreparedSpanWrite[],
    options?: TelemetryAppendOptions,
  ): Promise<void> {
    this.appendSizes.push(spans.length);
    this.appendOptions.push(options);
    this.spans.push(...spans);
  }

  async listTraceSpans(): Promise<OTelSpan[]> {
    return [];
  }

  async listTraceSpansForTraceIds(): Promise<{ spans: OTelSpan[]; truncated: boolean }> {
    return { spans: [], truncated: false };
  }

  async listTraceSpansByKeys(): Promise<OTelSpan[]> {
    return [];
  }

  async listTraceSpansPage(): ReturnType<TraceStore['listTraceSpansPage']> {
    return { spans: [], pagination: { limit: 100, nextCursor: null } };
  }

  async getTraceOverview(): Promise<never> {
    throw new Error('not implemented');
  }

  async getTraceRootSpanIds(): Promise<ReadonlyMap<string, string | null>> {
    return new Map();
  }

  async getSpan(): Promise<OTelSpan | null> {
    return null;
  }

  async getConversationSpan(): Promise<OTelSpan | null> {
    return null;
  }

  async listSpans(): ReturnType<TraceStore['listSpans']> {
    return { spans: [], pagination: { limit: 100, nextCursor: null } };
  }

  async countSpans(): Promise<number> {
    return 0;
  }

  async clear(): Promise<void> {}
}

class CapturingLogStore implements LogStore {
  readonly logs: OTelLogRecord[] = [];

  async appendLogs(_ctx: string, logs: OTelLogRecord[]): Promise<void> {
    this.logs.push(...logs);
  }

  async listLogs(): ReturnType<LogStore['listLogs']> {
    return { logs: [], pagination: { limit: 100, nextCursor: null } };
  }

  async countLogs(): Promise<number> {
    return 0;
  }

  async clearLogs(): Promise<void> {}
}

class CapturingMetricStore implements MetricStore {
  readonly metrics: OTelMetricPoint[] = [];

  async appendMetrics(_ctx: string, metrics: OTelMetricPoint[]): Promise<void> {
    this.metrics.push(...metrics);
  }

  async listMetrics(): ReturnType<MetricStore['listMetrics']> {
    return { metrics: [], pagination: { limit: 100, nextCursor: null } };
  }

  async countMetrics(): Promise<number> {
    return 0;
  }

  async clearMetrics(): Promise<void> {}
}

class CapturingSummaryQueue implements TraceSummaryMaterializationQueue {
  readonly targets: TraceSummaryMaterializationInput[] = [];

  async requestTraceSummaryMaterialization(
    _ctx: string,
    targets: readonly TraceSummaryMaterializationInput[],
  ): Promise<void> {
    this.targets.push(...targets);
  }

  async claim(): Promise<TraceSummaryMaterializationJob[]> {
    return [];
  }

  async ack(): Promise<void> {}

  async nack(): Promise<void> {}
}

class FailingSummaryQueue extends CapturingSummaryQueue {
  override async requestTraceSummaryMaterialization(): Promise<void> {
    throw new Error('summary enqueue failed');
  }
}

class CapturingProjectActivationStore implements ProjectActivationStore {
  readonly activations: Array<{ projectId: string; activatedAt: number }> = [];

  async markProjectActivated(input: { projectId: string; activatedAt: number }): Promise<void> {
    this.activations.push(input);
  }
}
