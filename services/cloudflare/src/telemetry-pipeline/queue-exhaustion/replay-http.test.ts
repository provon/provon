import { describe, expect, it, vi } from 'vitest';
import { stableBlobFingerprint } from '@provon/observability/blob-fingerprint';
import { handleQueueExhaustionReplayRequest } from './replay-http.js';

function emptyBucket(): R2Bucket {
  return {
    list: vi.fn(async () => ({ objects: [], truncated: false })),
    get: vi.fn(async () => null),
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  } as unknown as R2Bucket;
}

function fakeBucket(initial: Record<string, Uint8Array>) {
  const data = new Map<string, Uint8Array>(Object.entries(initial));
  const puts: Array<{ key: string; body: Uint8Array }> = [];
  return {
    puts,
    async list({ prefix }: { prefix: string }) {
      return {
        objects: [...data.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
        truncated: false,
      };
    },
    async get(key: string) {
      const body = data.get(key);
      if (!body) return null;
      return {
        arrayBuffer: async () =>
          body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      };
    },
    async put(key: string, body: Uint8Array) {
      data.set(key, body);
      puts.push({ key, body });
    },
    async delete() {},
    bucket: () => ({}) as unknown as R2Bucket,
  };
}

function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function request(body: Record<string, unknown> | null, headers: Record<string, string> = {}) {
  return new Request('https://pipeline/internal/queue-exhaustion/replay', {
    method: body === null ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === null ? undefined : JSON.stringify(body),
  });
}

describe('handleQueueExhaustionReplayRequest', () => {
  it('rejects non-POST methods before touching queue bindings', async () => {
    const response = await handleQueueExhaustionReplayRequest(
      request(null, { Authorization: 'Bearer secret' }),
      { PROVON_AUTH_SECRET: 'secret', PROVON_BLOB_BUCKET: emptyBucket() },
    );
    expect(response.status).toBe(405);
  });

  it('rejects missing or wrong internal credentials with 401', async () => {
    const env = { PROVON_AUTH_SECRET: 'secret', PROVON_BLOB_BUCKET: emptyBucket() };
    await expect(
      handleQueueExhaustionReplayRequest(request({}), {}).then((r) => r.status),
    ).resolves.toBe(401);
    await expect(
      handleQueueExhaustionReplayRequest(request({}, { Authorization: 'Bearer wrong' }), env).then(
        (r) => r.status,
      ),
    ).resolves.toBe(401);
  });

  it('returns a 503 preview when the durable manifest bucket is absent despite valid auth', async () => {
    const response = await handleQueueExhaustionReplayRequest(
      request({}, { Authorization: 'Bearer secret' }),
      { PROVON_AUTH_SECRET: 'secret' },
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: expect.stringContaining('PROVON_BLOB_BUCKET'),
    });
  });

  it('runs an empty authenticated preview without invoking a producer binding', async () => {
    const response = await handleQueueExhaustionReplayRequest(
      request({}, { Authorization: 'Bearer secret' }),
      { PROVON_AUTH_SECRET: 'secret', PROVON_BLOB_BUCKET: emptyBucket() },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({ mode: 'preview', planned: 0, entries: [] }),
    );
  });

  it('applies a validated ingest manifest through the real producer binding spy', async () => {
    const staged = new TextEncoder().encode('{"resourceSpans":[]}');
    const manifestKey = 'queue-exhaustion/manifests/ingest/http-ingest-1.json';
    const blobKey = 'queue-exhaustion/blobs/ingest/http-ingest-1.bin';
    const record = {
      kind: 'queue.exhaustion.manifest',
      role: 'ingest',
      messageId: 'http-ingest-1',
      error: 'decode failed',
      attempts: 5,
      maxAttempts: 5,
      deadLetteredAtMs: 500,
      blob: {
        key: blobKey,
        sizeBytes: staged.byteLength,
        payloadContentHash: stableBlobFingerprint(staged),
      },
      replay: { enqueues: 0 },
      source: {
        id: 'job-http-1',
        organizationId: 'org-1',
        projectId: 'proj-1',
        signal: 'traces',
        payloadFormat: 'otlp_http_json_v1',
        contentType: 'application/json',
        blobKey: 'staging/job-http-1.json',
        payloadContentHash: stableBlobFingerprint(staged),
        idempotencyKey: 'idem-http-1',
        sizeBytes: staged.byteLength,
        createdAtMs: 100,
      },
    };
    const bucket = fakeBucket({
      [manifestKey]: jsonBytes(record),
      [blobKey]: staged,
    });
    const ingestSend = vi.fn(async () => undefined);

    const response = await handleQueueExhaustionReplayRequest(
      new Request('https://pipeline/internal/queue-exhaustion/replay', {
        method: 'POST',
        headers: { Authorization: 'Bearer secret', 'content-type': 'application/json' },
        body: JSON.stringify({ apply: true }),
      }),
      {
        PROVON_AUTH_SECRET: 'secret',
        PROVON_BLOB_BUCKET: bucket as unknown as R2Bucket,
        PROVON_INGEST_QUEUE: { send: ingestSend },
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({ mode: 'apply', applied: true, sent: 1, planned: 1 }),
    );
    expect(ingestSend).toHaveBeenCalledOnce();
    expect(ingestSend.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ id: 'job-http-1', idempotencyKey: 'idem-http-1' }),
    );
    const updated = bucket.puts.find((entry) => entry.key === manifestKey);
    expect(updated).toBeDefined();
    const updatedBody =
      typeof updated!.body === 'string' ? updated!.body : new TextDecoder().decode(updated!.body);
    expect(JSON.parse(updatedBody).replay.enqueues).toBe(1);
  });

  it('applies a summary manifest without a blob through the summary producer binding spy', async () => {
    const manifestKey = 'queue-exhaustion/manifests/telemetry-summary/http-summary-1.json';
    const record = {
      kind: 'queue.exhaustion.manifest',
      role: 'telemetry-summary',
      messageId: 'http-summary-1',
      error: 'projection unavailable',
      attempts: 5,
      maxAttempts: 5,
      deadLetteredAtMs: 500,
      replay: { enqueues: 0 },
      source: {
        kind: 'telemetry.summary_materialization.dead_letter',
        projectId: 'proj-1',
        sourceMessageId: 'http-summary-1',
        traceIds: ['trace-http-1'],
        eventDate: '2026-10-31',
        createdAtMs: 90,
      },
    };
    const bucket = fakeBucket({ [manifestKey]: jsonBytes(record) });
    const summarySend = vi.fn(async () => undefined);

    const response = await handleQueueExhaustionReplayRequest(
      new Request('https://pipeline/internal/queue-exhaustion/replay', {
        method: 'POST',
        headers: { Authorization: 'Bearer secret', 'content-type': 'application/json' },
        body: JSON.stringify({ apply: true }),
      }),
      {
        PROVON_AUTH_SECRET: 'secret',
        PROVON_BLOB_BUCKET: bucket as unknown as R2Bucket,
        PROVON_TELEMETRY_SUMMARY_QUEUE: { send: summarySend },
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({ mode: 'apply', sent: 1, planned: 1 }),
    );
    expect(summarySend).toHaveBeenCalledOnce();
    expect(summarySend.mock.calls[0]![0]).toEqual(
      expect.objectContaining({
        kind: 'telemetry.summary_materialization',
        projectId: 'proj-1',
        traceIds: ['trace-http-1'],
      }),
    );
  });

  it('rejects malformed JSON with 400 after authentication', async () => {
    const request_ = new Request('https://pipeline/internal/queue-exhaustion/replay', {
      method: 'POST',
      headers: { Authorization: 'Bearer secret' },
      body: 'not-json',
    });
    const response = await handleQueueExhaustionReplayRequest(request_, {
      PROVON_AUTH_SECRET: 'secret',
      PROVON_BLOB_BUCKET: emptyBucket(),
    });
    expect(response.status).toBe(400);
  });
});
