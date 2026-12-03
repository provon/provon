import { describe, expect, it } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type { ClaimedIngestJob, IngestJob, IngestQueue } from '@provon/observability/ingest/queue';
import { IngestBackpressureError } from '@provon/observability/ingest/queue';
import { StableContentHasher } from '@provon/observability/blob-fingerprint';
import {
  type BlobBody,
  type BlobPutInput,
  type BlobPutResult,
  type BlobPutStreamInput,
  type BlobStore,
} from '@provon/observability/blob-store';
import { createOtlpRoute } from './otlp-route.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

describe('createOtlpRoute async staging', () => {
  it('streams decoded OTLP payloads into BlobStore before enqueueing', async () => {
    const blobStore = new StreamingOnlyBlobStore();
    const ingestQueue = new RecordingIngestQueue();
    const app = createOtlpRoute({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      blobStore,
      ingestQueue,
      generateJobId: () => 'job_1',
      now: () => 1_700_000_000_000,
    });

    const res = await app.request('/v1/traces', {
      method: 'POST',
      headers: {
        authorization: 'Bearer provon',
        'content-type': 'application/json',
      },
      body: chunkedStream(['{"resourceSpans":[', ']}']),
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ queued: true, jobId: 'job_1' });
    expect(blobStore.putCalls).toBe(0);
    expect(blobStore.putStreamCalls).toBe(1);
    expect(await blobStore.get(ingestQueue.jobs[0]!.blobKey)).toEqual(
      new TextEncoder().encode('{"resourceSpans":[]}'),
    );
    expect(ingestQueue.jobs[0]).toMatchObject({
      id: 'job_1',
      payloadFormat: 'otlp_http_json_v1',
      contentEncoding: 'identity',
      sizeBytes: 20,
    });
  });

  it('rejects payloads that exceed the decoded staging limit', async () => {
    const blobStore = new StreamingOnlyBlobStore();
    const ingestQueue = new RecordingIngestQueue();
    const app = createOtlpRoute({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      blobStore,
      ingestQueue,
      maxBodyBytes: 4,
      generateJobId: () => 'job_1',
      now: () => 1_700_000_000_000,
    });

    const res = await app.request('/v1/traces', {
      method: 'POST',
      headers: {
        authorization: 'Bearer provon',
        'content-type': 'application/json',
      },
      body: chunkedStream(['123', '45']),
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });

    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: 'PAYLOAD_TOO_LARGE' },
    });
    expect(ingestQueue.jobs).toHaveLength(0);
  });

  it('accepts protobuf OTLP payloads when runtime decoders are configured', async () => {
    const blobStore = new StreamingOnlyBlobStore();
    const ingestQueue = new RecordingIngestQueue();
    const app = createOtlpRoute({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      blobStore,
      ingestQueue,
      otlpProtobufDecoders: {
        traces: async () => ({}),
      },
      generateJobId: () => 'job_1',
      now: () => 1_700_000_000_000,
    });

    const res = await app.request('/v1/traces', {
      method: 'POST',
      headers: {
        authorization: 'Bearer provon',
        'content-type': 'application/x-protobuf',
      },
      body: new Uint8Array([1, 2, 3]),
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ queued: true, jobId: 'job_1' });
    expect(ingestQueue.jobs[0]).toMatchObject({
      payloadFormat: 'otlp_http_protobuf_v1',
      contentType: 'application/x-protobuf',
      sizeBytes: 3,
    });
  });

  it('rejects disabled OTLP signals before staging payloads', async () => {
    const blobStore = new StreamingOnlyBlobStore();
    const ingestQueue = new RecordingIngestQueue();
    const app = createOtlpRoute({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      blobStore,
      ingestQueue,
      enabledSignals: ['traces'],
    });

    const res = await app.request('/v1/logs', {
      method: 'POST',
      headers: {
        authorization: 'Bearer provon',
        'content-type': 'application/json',
      },
      body: '{"resourceLogs":[]}',
    });

    expect(res.status).toBe(501);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: 'OTLP_SIGNAL_NOT_ENABLED' },
    });
    expect(blobStore.putCalls).toBe(0);
    expect(blobStore.putStreamCalls).toBe(0);
    expect(ingestQueue.jobs).toHaveLength(0);
  });

  it('rejects logs and metrics by default (traces-only HTTP ingestion API)', async () => {
    const blobStore = new StreamingOnlyBlobStore();
    const ingestQueue = new RecordingIngestQueue();
    const app = createOtlpRoute({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      blobStore,
      ingestQueue,
    });

    for (const path of ['/v1/logs', '/v1/metrics']) {
      const res = await app.request(path, {
        method: 'POST',
        headers: {
          authorization: 'Bearer provon',
          'content-type': 'application/json',
        },
        body: '{}',
      });
      expect(res.status).toBe(501);
      await expect(res.json()).resolves.toMatchObject({
        error: { code: 'OTLP_SIGNAL_NOT_ENABLED' },
      });
    }
    expect(ingestQueue.jobs).toHaveLength(0);
  });

  it('returns backpressure and deletes staged payload when admission fails during enqueue', async () => {
    const blobStore = new StreamingOnlyBlobStore();
    const ingestQueue = new RecordingIngestQueue();
    ingestQueue.enqueueError = new IngestBackpressureError({
      isBackpressured: true,
      reason: 'ingest queue has 1 pending/in-flight jobs',
      pendingJobs: 1,
      maxPendingJobs: 1,
      retryAfterMs: 1_000,
    });
    const app = createOtlpRoute({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      blobStore,
      ingestQueue,
      generateJobId: () => 'job_1',
      now: () => 1_700_000_000_000,
    });

    const res = await app.request('/v1/traces', {
      method: 'POST',
      headers: {
        authorization: 'Bearer provon',
        'content-type': 'application/json',
      },
      body: '{"resourceSpans":[]}',
    });

    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('1');
    await expect(res.json()).resolves.toMatchObject({
      error: {
        code: 'INGEST_QUEUE_BACKPRESSURE',
        details: { pendingJobs: 1, maxPendingJobs: 1 },
      },
    });
    expect(blobStore.objects.size).toBe(0);
    expect(ingestQueue.jobs).toHaveLength(0);
  });

  it('returns a retryable error when durable staging is unavailable', async () => {
    const blobStore = new StreamingOnlyBlobStore();
    blobStore.putStreamError = new Error('R2 multipart unavailable');
    const app = createOtlpRoute({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      blobStore,
      ingestQueue: new RecordingIngestQueue(),
    });

    const res = await app.request('/v1/traces', {
      method: 'POST',
      headers: {
        authorization: 'Bearer provon',
        'content-type': 'application/json',
      },
      body: '{"resourceSpans":[]}',
    });

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: 'OTLP_STAGING_UNAVAILABLE' },
    });
  });
});

class StreamingOnlyBlobStore implements BlobStore {
  readonly objects = new Map<string, Uint8Array>();
  putCalls = 0;
  putStreamCalls = 0;
  putStreamError: unknown;

  async put(_input: BlobPutInput): Promise<BlobPutResult> {
    this.putCalls += 1;
    throw new Error('put should not be used for async OTLP staging');
  }

  async putStream(input: BlobPutStreamInput): Promise<BlobPutResult> {
    this.putStreamCalls += 1;
    if (this.putStreamError) throw this.putStreamError;
    const reader = input.body.getReader();
    const hasher = new StableContentHasher();
    const chunks: Uint8Array[] = [];
    let sizeBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      sizeBytes += value.byteLength;
      hasher.update(value);
    }
    const body = concatBytes(chunks, sizeBytes);
    this.objects.set(input.key, body);
    return { key: input.key, sizeBytes, contentHash: hasher.digest() };
  }

  async get(key: string): Promise<BlobBody | null> {
    return this.objects.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

class RecordingIngestQueue implements IngestQueue {
  readonly jobs: IngestJob[] = [];
  enqueueError: unknown = undefined;

  async enqueue(job: IngestJob): Promise<void> {
    if (this.enqueueError) throw this.enqueueError;
    this.jobs.push(job);
  }

  async claim(): Promise<ClaimedIngestJob[]> {
    return [];
  }

  async ack(): Promise<void> {}

  async defer(): Promise<void> {}

  async nack(): Promise<void> {}
}

function chunkedStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoded = chunks.map((chunk) => new TextEncoder().encode(chunk));
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of encoded) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}
