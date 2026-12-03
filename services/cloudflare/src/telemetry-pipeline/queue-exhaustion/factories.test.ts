import { describe, expect, it, vi } from 'vitest';
import type { BlobBody, BlobListEntry, BlobStore } from '@provon/observability/blob-store';
import type { IngestDeadLetterJob } from '@provon/observability/ingest/queue';
import { stableBlobFingerprint } from '@provon/observability/blob-fingerprint';
import {
  buildGatewayExhaustionSink,
  buildIngestExhaustionSink,
  buildInvalidIngestQuarantineSink,
  buildSummaryExhaustionSink,
  resolveExhaustionManifestStore,
} from './factories.js';
import { CloudflareQueueExhaustionManifestStore } from './manifest-store.js';
import type { CloudflareTraceSummaryMaterializationDeadLetterRecord } from '../../platform/queues/trace-summary-materialization-queue.js';

class MemoryBlobStore implements BlobStore {
  readonly blobs = new Map<string, BlobBody>();

  async get(key: string): Promise<BlobBody | null> {
    return this.blobs.get(key) ?? null;
  }

  async put(input: { key: string; body: BlobBody }) {
    this.blobs.set(input.key, input.body);
    return { key: input.key, sizeBytes: 0, contentHash: 'memory' };
  }

  async delete(key: string): Promise<void> {
    this.blobs.delete(key);
  }

  async *listPrefix(prefix: string): AsyncIterable<BlobListEntry> {
    for (const key of this.blobs.keys()) {
      if (key.startsWith(prefix)) yield { key };
    }
  }
}

function ingestDeadLetterJob(overrides: Partial<IngestDeadLetterJob> = {}): IngestDeadLetterJob {
  return {
    id: 'job-1',
    organizationId: 'org-1',
    projectId: 'proj-1',
    signal: 'traces',
    payloadFormat: 'otlp_http_json_v1',
    contentType: 'application/json',
    blobKey: 'otlp-staging/projects/proj-1/job-1.json',
    payloadContentHash: 'producer-hash',
    idempotencyKey: 'idem-1',
    sizeBytes: 10,
    createdAtMs: 100,
    error: 'decode failed',
    attempts: 5,
    deadLetteredAtMs: 500,
    ...overrides,
  };
}

const summaryRecord = (): CloudflareTraceSummaryMaterializationDeadLetterRecord => ({
  kind: 'telemetry.summary_materialization.dead_letter',
  projectId: 'proj-1',
  sourceMessageId: 'summary-msg-1',
  traceIds: ['trace-1'],
  eventDate: '2026-10-31',
  createdAtMs: 90,
  attempts: 5,
  maxAttempts: 5,
  error: 'projection unavailable',
  deadLetteredAtMs: 500,
});

describe('queue exhaustion factories', () => {
  it('returns no sink when neither durable store nor notification binding exists', () => {
    expect(resolveExhaustionManifestStore({})).toBeUndefined();
    expect(buildIngestExhaustionSink({}, undefined)).toBeUndefined();
    expect(buildSummaryExhaustionSink({}, undefined)).toBeUndefined();
    expect(buildInvalidIngestQuarantineSink(undefined)).toBeUndefined();
  });

  it('persists the ingest manifest before best-effort DLQ notification and tolerates notification failure', async () => {
    const blobs = new MemoryBlobStore();
    const staged = new TextEncoder().encode('{"resourceSpans":[]}');
    const job = ingestDeadLetterJob({
      payloadContentHash: stableBlobFingerprint(staged),
      sizeBytes: staged.byteLength,
    });
    blobs.blobs.set(job.blobKey, staged);
    const store = new CloudflareQueueExhaustionManifestStore(blobs);
    const callOrder: string[] = [];
    const dlqSend = vi.fn(async () => {
      callOrder.push('dlq-send');
      throw new Error('DLQ unavailable');
    });
    const sink = buildIngestExhaustionSink({ PROVON_INGEST_DLQ: { send: dlqSend } }, store);

    await sink!.recordExhaustion(job, { maxAttempts: 5, messageId: 'phys-msg-1' });

    expect(dlqSend).toHaveBeenCalledOnce();
    const keys = await store.listManifestKeys('ingest');
    expect(keys).toHaveLength(1);
    const record = await store.readManifest(keys[0]!);
    expect(record?.role).toBe('ingest');
    expect(record?.messageId).toBe('phys-msg-1');
    expect(record?.blob?.key.startsWith('queue-exhaustion/blobs/ingest/')).toBe(true);
    expect(blobs.blobs.has(record!.blob!.key)).toBe(true);
    expect(callOrder).toEqual(['dlq-send']);
  });

  it('persists summary exhaustion records without a raw blob copy', async () => {
    const blobs = new MemoryBlobStore();
    const store = new CloudflareQueueExhaustionManifestStore(blobs);
    const dlqSend = vi.fn(async () => undefined);
    const sink = buildSummaryExhaustionSink(
      { PROVON_TELEMETRY_SUMMARY_DLQ: { send: dlqSend } },
      store,
    );

    await sink!.recordExhaustion(summaryRecord());

    const keys = await store.listManifestKeys('telemetry-summary');
    const record = await store.readManifest(keys[0]!);
    expect(record?.role).toBe('telemetry-summary');
    expect(record?.blob).toBeUndefined();
    expect(record?.source).toEqual(expect.objectContaining({ traceIds: ['trace-1'] }));
    expect(dlqSend).toHaveBeenCalledOnce();
  });

  it('quarantines invalid ingest evidence without producer fingerprint verification and without a notification binding', async () => {
    const blobs = new MemoryBlobStore();
    const staged = 'malformed bytes';
    blobs.blobs.set('otlp-staging/projects/proj-1/invalid.json', staged);
    const store = new CloudflareQueueExhaustionManifestStore(blobs);
    const sink = buildInvalidIngestQuarantineSink(store);
    const job = ingestDeadLetterJob({
      id: 'invalid-job-1',
      blobKey: 'otlp-staging/projects/proj-1/invalid.json',
      payloadContentHash: 'wrong-producer-hash',
      sizeBytes: staged.length,
    });

    await sink!.quarantineInvalidClaim(job, { messageId: 'phys-invalid-1' });

    const keys = await store.listManifestKeys('invalid-ingest');
    const record = await store.readManifest(keys[0]!);
    expect(record?.classification).toBe('invalid_rejected');
    expect(record?.role).toBe('invalid-ingest');
    expect(record?.blob?.key.startsWith('queue-exhaustion/blobs/invalid-ingest/')).toBe(true);
    expect(blobs.blobs.has(record!.blob!.key)).toBe(true);
  });

  it('builds the gateway sink from the same durable store', () => {
    const blobs = new MemoryBlobStore();
    const store = new CloudflareQueueExhaustionManifestStore(blobs);
    expect(buildGatewayExhaustionSink({}, store)).toBeDefined();
  });
});
