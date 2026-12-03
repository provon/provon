import { describe, expect, it } from 'vitest';
import type { BlobBody, BlobListEntry, BlobStore } from '@provon/observability/blob-store';
import { stableBlobFingerprint } from '@provon/observability/blob-fingerprint';
import {
  CloudflareQueueExhaustionManifestStore,
  queueExhaustionManifestKey,
  type QueueExhaustionManifestPutInput,
} from './manifest-store.js';

class MapBlobStore implements BlobStore {
  readonly blobs = new Map<string, BlobBody>();
  readonly deleted: string[] = [];

  async get(key: string): Promise<BlobBody | null> {
    return this.blobs.get(key) ?? null;
  }

  async put(input: { key: string; body: BlobBody }) {
    this.blobs.set(input.key, input.body);
    return {
      key: input.key,
      sizeBytes:
        typeof input.body === 'string'
          ? new TextEncoder().encode(input.body).byteLength
          : input.body.byteLength,
      contentHash: 'test-hash',
    };
  }

  async delete(key: string): Promise<void> {
    this.blobs.delete(key);
    this.deleted.push(key);
  }

  async *listPrefix(prefix: string): AsyncIterable<BlobListEntry> {
    for (const key of this.blobs.keys()) {
      if (key.startsWith(prefix)) yield { key };
    }
  }
}

const ingestBody = new TextEncoder().encode('{"spans":[]}');

function input(
  overrides: Partial<QueueExhaustionManifestPutInput> = {},
): QueueExhaustionManifestPutInput {
  return {
    role: 'ingest',
    messageId: 'msg-1',
    error: 'decode failed',
    attempts: 5,
    maxAttempts: 5,
    deadLetteredAtMs: 1_000,
    blob: {
      key: 'otlp-staging/projects/proj-1/job-1.json',
      sizeBytes: ingestBody.byteLength,
      payloadContentHash: stableBlobFingerprint(ingestBody),
      verifyFingerprint: stableBlobFingerprint,
    },
    source: { id: 'job-1' },
    ...overrides,
  };
}

describe('CloudflareQueueExhaustionManifestStore', () => {
  it('copies the raw blob outside staging prefixes and writes a manifest', async () => {
    const store = new MapBlobStore();
    store.blobs.set(input().blob!.key, ingestBody);
    const manifestStore = new CloudflareQueueExhaustionManifestStore(store);

    const record = await manifestStore.persistRecord(input());

    expect(record.blob!.key.startsWith('queue-exhaustion/blobs/ingest/')).toBe(true);
    expect(await store.get(record.blob!.key)).toEqual(ingestBody);
    expect(record.blob!.payloadContentHash).toBe(stableBlobFingerprint(ingestBody));
    expect(record.replay.enqueues).toBe(0);
    const manifestKey = queueExhaustionManifestKey(record);
    const manifest = await manifestStore.readManifest(manifestKey);
    expect(manifest?.error).toBe('decode failed');
  });

  it('throws before any write when the source blob is missing', async () => {
    const store = new MapBlobStore();
    const manifestStore = new CloudflareQueueExhaustionManifestStore(store);

    await expect(manifestStore.persistRecord(input())).rejects.toThrow(
      'Exhaustion source blob missing',
    );
    expect(store.blobs.size).toBe(0);
  });

  it('rejects a producer-reported size/hash mismatch before manifest write', async () => {
    const store = new MapBlobStore();
    store.blobs.set(input().blob!.key, ingestBody);
    const manifestStore = new CloudflareQueueExhaustionManifestStore(store);

    await expect(
      manifestStore.persistRecord(
        input({
          blob: {
            key: input().blob!.key,
            sizeBytes: ingestBody.byteLength + 1,
            payloadContentHash: stableBlobFingerprint(ingestBody),
            verifyFingerprint: stableBlobFingerprint,
          },
        }),
      ),
    ).rejects.toThrow('size mismatch');

    await expect(
      manifestStore.persistRecord(
        input({
          blob: {
            key: input().blob!.key,
            sizeBytes: ingestBody.byteLength,
            payloadContentHash: 'not-the-real-fingerprint',
            verifyFingerprint: stableBlobFingerprint,
          },
        }),
      ),
    ).rejects.toThrow('fingerprint mismatch');
    expect(store.blobs.size).toBe(1);
  });

  it('overwrites redelivered records on the stable messageId key and preserves replay counters', async () => {
    const store = new MapBlobStore();
    store.blobs.set(input().blob!.key, ingestBody);
    const manifestStore = new CloudflareQueueExhaustionManifestStore(store);

    const first = await manifestStore.persistRecord(input());
    await manifestStore.writeManifest({
      ...first,
      replay: { enqueues: 2, lastReplayedAtMs: 5_000 },
    });
    const second = await manifestStore.persistRecord(input({ deadLetteredAtMs: 9_000 }));

    expect(queueExhaustionManifestKey(first)).toBe(queueExhaustionManifestKey(second));
    expect(second.replay.enqueues).toBe(2);
    expect(second.deadLetteredAtMs).toBe(9_000);
    const manifests = [...store.blobs.keys()].filter((key) => key.includes('manifests/ingest/'));
    expect(manifests).toHaveLength(1);
  });

  it('persists summary records without a blob copy', async () => {
    const store = new MapBlobStore();
    const manifestStore = new CloudflareQueueExhaustionManifestStore(store);

    const record = await manifestStore.persistRecord({
      role: 'telemetry-summary',
      messageId: 'summary-msg-1',
      error: 'materialization failed',
      attempts: 5,
      maxAttempts: 5,
      deadLetteredAtMs: 2_000,
      source: { projectId: 'proj-1', traceIds: ['trace-1'] },
    });

    expect(record.blob).toBeUndefined();
    expect(store.blobs.has(queueExhaustionManifestKey(record))).toBe(true);
  });

  it('lists manifests filtered by role and cascades removal to the copied blob', async () => {
    const store = new MapBlobStore();
    store.blobs.set('otlp-staging/projects/proj-1/job-1.json', ingestBody);
    const manifestStore = new CloudflareQueueExhaustionManifestStore(store);

    const ingestRecord = await manifestStore.persistRecord(input());
    const manifestKey = queueExhaustionManifestKey(ingestRecord);
    const ingestKeys = await manifestStore.listManifestKeys('ingest');
    expect(ingestKeys).toEqual([manifestKey]);

    await manifestStore.removeManifest(manifestKey);
    expect(store.deleted).toContain(manifestKey);
    expect(store.deleted).toContain(ingestRecord.blob!.key);
  });
});
