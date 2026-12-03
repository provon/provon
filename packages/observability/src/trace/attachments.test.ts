import { describe, expect, it, vi, type Mock } from 'vitest';
import type { BlobBody, BlobPutInput, BlobPutStreamInput, BlobStore } from '../blob-store.js';
import {
  externalizeTraceAttachments,
  sanitizeTraceAttachments,
  TraceAttachmentExternalizer,
} from './attachments.js';

const PROJECT_ID = 'project_1';
const PNG_1X1 = 'iVBORw0KGgo=';

function byteLength(body: BlobBody): number {
  return typeof body === 'string' ? new TextEncoder().encode(body).byteLength : body.byteLength;
}

/** Recording BlobStore double: writes are captured for direct assertions only. */
function recordingBlobStore() {
  const writes = new Map<string, BlobBody>();
  const put: Mock<BlobStore['put']> = vi.fn(async (input: BlobPutInput) => {
    writes.set(input.key, input.body);
    return { key: input.key, sizeBytes: byteLength(input.body), contentHash: `hash:${input.key}` };
  });
  const putStream: Mock<NonNullable<BlobStore['putStream']>> = vi.fn(
    async (input: BlobPutStreamInput) => {
      const bytes = new Uint8Array(await new Response(input.body).arrayBuffer());
      writes.set(input.key, bytes);
      return { key: input.key, sizeBytes: bytes.byteLength, contentHash: `hash:${input.key}` };
    },
  );
  const get: Mock<BlobStore['get']> = vi.fn(async (key: string) => writes.get(key) ?? null);
  return { store: { put, putStream, get }, writes, put, putStream, get };
}

/**
 * Concurrency probe for the write limiter: counts put calls and observes the
 * maximum number of calls in flight at once; no storage state is retained.
 */
function concurrencyBlobStore() {
  const stats = { count: 0, maxActive: 0 };
  let active = 0;
  const put: Mock<BlobStore['put']> = vi.fn(async (input: BlobPutInput) => {
    active += 1;
    stats.maxActive = Math.max(stats.maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active -= 1;
    stats.count += 1;
    return { key: input.key, sizeBytes: byteLength(input.body), contentHash: `hash:${input.key}` };
  });
  const get: Mock<BlobStore['get']> = vi.fn(async () => null);
  return { store: { put, get }, stats, put };
}

describe('trace attachment externalization', () => {
  it('stores exact data URIs in BlobStore and replaces them with trace_attachment references', async () => {
    const recording = recordingBlobStore();
    const blobStore = recording.store;
    const externalizer = new TraceAttachmentExternalizer({
      blobStore,
      now: () => 1234,
    });

    const span = {
      trace_id: 'trace_1',
      span_id: 'span_1',
      attributes: {
        image: `data:image/png;base64,${PNG_1X1}`,
      },
    };

    const externalized = (await externalizer.externalizeSpan(PROJECT_ID, span)) as {
      attributes: Record<string, unknown>;
    };
    const ref = externalized.attributes.image as {
      trace_attachment: {
        contentHash: string;
        blobKey: string;
        mimeType: string;
        sizeBytes: number;
        sha256: string;
        source: string;
      };
    };

    expect(ref.trace_attachment).toMatchObject({
      mimeType: 'image/png',
      sizeBytes: 8,
      source: 'data_uri',
    });
    expect(ref.trace_attachment.contentHash).toHaveLength(43);
    expect(ref.trace_attachment.blobKey).toBe(
      `projects/project_1/blobs/1970/01/01/trace-attachments/${ref.trace_attachment.contentHash}`,
    );
    expect(await blobStore.get(ref.trace_attachment.blobKey)).toEqual(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  });

  it('uses a project-scoped content-addressed key for duplicate attachments', async () => {
    const recording = recordingBlobStore();
    const blobStore = recording.store;
    const externalizer = new TraceAttachmentExternalizer({ blobStore, now: () => 1234 });

    const first = (await externalizer.externalizeSpan(PROJECT_ID, {
      trace_id: 'trace_1',
      span_id: 'span_1',
      attributes: { image: `data:image/png;base64,${PNG_1X1}` },
    })) as {
      attributes: { image: { trace_attachment: { blobKey: string; contentHash: string } } };
    };
    const second = (await externalizer.externalizeSpan(PROJECT_ID, {
      trace_id: 'trace_2',
      span_id: 'span_2',
      attributes: { image: `data:image/png;base64,${PNG_1X1}` },
    })) as {
      attributes: { image: { trace_attachment: { blobKey: string; contentHash: string } } };
    };

    expect(second.attributes.image.trace_attachment.contentHash).toBe(
      first.attributes.image.trace_attachment.contentHash,
    );
    expect(second.attributes.image.trace_attachment.blobKey).toBe(
      first.attributes.image.trace_attachment.blobKey,
    );
    expect(first.attributes.image.trace_attachment.blobKey).toBe(
      `projects/project_1/blobs/1970/01/01/trace-attachments/${first.attributes.image.trace_attachment.contentHash}`,
    );
  });

  it('bounds concurrent blob writes across recursively discovered attachments', async () => {
    const concurrency = concurrencyBlobStore();
    const blobStore = concurrency.store;
    const externalizer = new TraceAttachmentExternalizer({
      blobStore,
      now: () => 1234,
      maxConcurrentWrites: 2,
    });

    await externalizer.externalizeSpan(PROJECT_ID, {
      trace_id: 'trace_concurrency',
      span_id: 'span_concurrency',
      attributes: {
        attachments: Array.from({ length: 6 }, (_, index) => ({
          type: 'trace_attachment',
          source: 'large_text',
          mime_type: 'text/plain',
          content: `attachment-${index}`,
        })),
      },
    });

    expect(concurrency.stats.count).toBe(6);
    expect(concurrency.stats.maxActive).toBe(2);
  });

  it('externalizes OpenAI-style blob content without keeping inline base64', async () => {
    const recording = recordingBlobStore();
    const blobStore = recording.store;
    const externalized = (await externalizeTraceAttachments(
      {
        type: 'blob',
        mime_type: 'image/jpeg',
        content: 'aGVsbG8=',
      },
      {
        projectId: PROJECT_ID,
        blobStore,
        traceId: 'trace_2',
        spanId: 'span_2',
        createdAt: 99,
      },
    )) as { content: { trace_attachment: { blobKey: string; mimeType: string; source: string } } };

    expect(externalized.content.trace_attachment).toMatchObject({
      mimeType: 'image/jpeg',
      source: 'blob_content',
    });
    expect(await blobStore.get(externalized.content.trace_attachment.blobKey)).toEqual(
      new TextEncoder().encode('hello'),
    );
  });

  it('externalizes large non-data-uri text without scanning it as an attachment', async () => {
    const recording = recordingBlobStore();
    const blobStore = recording.store;
    const value = 'retrieval chunk '.repeat(10);

    const externalized = (await externalizeTraceAttachments(value, {
      projectId: PROJECT_ID,
      blobStore,
      traceId: 'trace_text',
      spanId: 'span_text',
      createdAt: 100,
      limits: { largeTextThresholdBytes: 32 },
    })) as {
      trace_attachment: { blobKey: string; mimeType: string; source: string; sizeBytes: number };
    };

    expect(externalized.trace_attachment).toMatchObject({
      mimeType: 'text/plain',
      source: 'large_text',
      sizeBytes: new TextEncoder().encode(value).byteLength,
    });
    expect(await blobStore.get(externalized.trace_attachment.blobKey)).toEqual(
      new TextEncoder().encode(value),
    );
  });

  it('records oversized data URIs as omitted references instead of decoding them', async () => {
    const recording = recordingBlobStore();
    const blobStore = recording.store;
    const externalized = (await externalizeTraceAttachments(`data:image/png;base64,${PNG_1X1}`, {
      projectId: PROJECT_ID,
      blobStore,
      traceId: 'trace_oversized',
      spanId: 'span_oversized',
      createdAt: 101,
      limits: { maxAttachmentBytes: 4 },
    })) as {
      trace_attachment: {
        blobKey: string;
        error: string;
        source: string;
        truncated: boolean;
      };
    };

    expect(externalized.trace_attachment).toMatchObject({
      blobKey: '',
      source: 'omitted',
      truncated: true,
    });
    expect(externalized.trace_attachment.error).toContain('attachment exceeds maximum size');
    expect(recording.put).not.toHaveBeenCalled();
    expect(recording.putStream).not.toHaveBeenCalled();
  });

  it('externalizes provider-specific inline base64 data fields', async () => {
    const recording = recordingBlobStore();
    const blobStore = recording.store;
    const externalized = (await externalizeTraceAttachments(
      {
        inline_data: {
          mime_type: 'image/png',
          data: PNG_1X1,
        },
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: 'aGVsbG8=',
        },
        input: {
          type: 'input_file',
          file_data: 'data:text/plain;base64,aGVsbG8=',
        },
      },
      {
        projectId: PROJECT_ID,
        blobStore,
        traceId: 'trace_provider',
        spanId: 'span_provider',
        createdAt: 1234,
      },
    )) as {
      inline_data: { data: { trace_attachment: { source: string; mimeType: string } } };
      source: { data: { trace_attachment: { source: string; mimeType: string } } };
      input: { file_data: { trace_attachment: { source: string; mimeType: string } } };
    };

    expect(externalized.inline_data.data.trace_attachment).toMatchObject({
      source: 'inline_data',
      mimeType: 'image/png',
    });
    expect(externalized.source.data.trace_attachment).toMatchObject({
      source: 'source_data',
      mimeType: 'application/pdf',
    });
    expect(externalized.input.file_data.trace_attachment).toMatchObject({
      source: 'input_file',
      mimeType: 'text/plain',
    });
  });

  it('replaces embedded data URIs using the bounded scanner', async () => {
    const recording = recordingBlobStore();
    const blobStore = recording.store;
    const externalized = (await externalizeTraceAttachments(
      `before (data:image/png;base64,${PNG_1X1}) after`,
      {
        projectId: PROJECT_ID,
        blobStore,
        traceId: 'trace_embedded',
        spanId: 'span_embedded',
        createdAt: 102,
      },
    )) as string;

    expect(externalized).toMatch(
      /^before \(\[[^:]+: base64 attachment omitted \(image\/png, 8 B\)\]\) after$/,
    );
  });

  it('sanitizes base64 when no BlobStore is available', () => {
    expect(
      sanitizeTraceAttachments({
        image: `data:image/png;base64,${PNG_1X1}`,
        blob: { type: 'blob', mime_type: 'image/png', content: PNG_1X1 },
      }),
    ).toEqual({
      image: '[base64 attachment omitted (image/png, 8 B)]',
      blob: {
        type: 'blob',
        mime_type: 'image/png',
        content: '[base64 attachment omitted (image/png, 8 B)]',
      },
    });
  });
});
