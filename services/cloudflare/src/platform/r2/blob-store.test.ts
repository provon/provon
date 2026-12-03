import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { stableBlobFingerprint } from '@provon/observability/blob-fingerprint';
import { R2BlobStore, type R2BucketBinding } from './blob-store.js';

describe('R2BlobStore', () => {
  it('writes stream payloads into R2 while measuring size and hash', async () => {
    let storedBody: unknown;
    const bucket: R2BucketBinding = {
      put: vi.fn(async (_key, value) => {
        storedBody = value;
        expect(value).toBeInstanceOf(ReadableStream);
        expect(await streamText(value as ReadableStream<Uint8Array>)).toBe('hello world');
      }),
      get: vi.fn(),
      delete: vi.fn(),
      list: vi.fn(),
    };
    const store = new R2BlobStore(bucket);
    const body = streamFromChunks([
      new TextEncoder().encode('hello '),
      new TextEncoder().encode('world'),
    ]);

    const result = await store.putStream({
      key: 'objects/test.txt',
      body,
      sizeBytes: 11,
    });

    expect(storedBody).toBeInstanceOf(ReadableStream);
    expect(result).toEqual({
      key: 'objects/test.txt',
      sizeBytes: 11,
      contentHash: stableBlobFingerprint(new TextEncoder().encode('hello world')),
    });
  });

  it('uploads unknown-length streams in bounded multipart chunks', async () => {
    const uploadedBodies: Uint8Array[] = [];
    const complete = vi.fn(async () => undefined);
    const abort = vi.fn(async () => undefined);
    const bucket: R2BucketBinding = {
      put: vi.fn(),
      createMultipartUpload: vi.fn(async () => ({
        uploadPart: vi.fn(async (partNumber, value) => {
          uploadedBodies.push(copyBytes(value as Uint8Array));
          return { partNumber, etag: `etag-${partNumber}` };
        }),
        complete,
        abort,
      })),
      get: vi.fn(),
      delete: vi.fn(),
      list: vi.fn(),
    };
    const store = new R2BlobStore(bucket);
    const first = new Uint8Array(5 * 1024 * 1024);
    first.fill(1);
    const last = new Uint8Array([2, 3, 4]);
    const expected = new Uint8Array(first.byteLength + last.byteLength);
    expected.set(first);
    expected.set(last, first.byteLength);

    const result = await store.putStream({
      key: 'objects/unknown-length.bin',
      body: streamFromChunks([first.subarray(0, 2_000_000), first.subarray(2_000_000), last]),
    });

    expect(bucket.createMultipartUpload).toHaveBeenCalledWith('objects/unknown-length.bin');
    expect(uploadedBodies.map((body) => body.byteLength)).toEqual([5 * 1024 * 1024, 3]);
    expect(complete).toHaveBeenCalledWith([
      { partNumber: 1, etag: 'etag-1' },
      { partNumber: 2, etag: 'etag-2' },
    ]);
    expect(abort).not.toHaveBeenCalled();
    expect(result).toEqual({
      key: 'objects/unknown-length.bin',
      sizeBytes: expected.byteLength,
      contentHash: stableBlobFingerprint(expected),
    });
  });

  it('writes an unknown-length empty stream without creating a multipart upload', async () => {
    const bucket: R2BucketBinding = {
      put: vi.fn(async () => undefined),
      createMultipartUpload: vi.fn(),
      get: vi.fn(),
      delete: vi.fn(),
      list: vi.fn(),
    };
    const store = new R2BlobStore(bucket);

    const result = await store.putStream({
      key: 'objects/empty.bin',
      body: streamFromChunks([]),
    });

    expect(bucket.createMultipartUpload).not.toHaveBeenCalled();
    expect(bucket.put).toHaveBeenCalledWith('objects/empty.bin', new Uint8Array());
    expect(result).toEqual({
      key: 'objects/empty.bin',
      sizeBytes: 0,
      contentHash: stableBlobFingerprint(new Uint8Array()),
    });
  });

  it('aborts multipart uploads when a part fails', async () => {
    const abort = vi.fn(async () => undefined);
    const bucket: R2BucketBinding = {
      put: vi.fn(),
      createMultipartUpload: vi.fn(async () => ({
        uploadPart: vi.fn(async () => {
          throw new Error('part failed');
        }),
        complete: vi.fn(),
        abort,
      })),
      get: vi.fn(),
      delete: vi.fn(),
      list: vi.fn(),
    };
    const store = new R2BlobStore(bucket);

    await expect(
      store.putStream({
        key: 'objects/failed.bin',
        body: streamFromChunks([new Uint8Array([1])]),
      }),
    ).rejects.toThrow('part failed');
    expect(abort).toHaveBeenCalledOnce();
  });

  it('deletes multiple objects in one R2 call', async () => {
    const bucket: R2BucketBinding = {
      put: vi.fn(),
      get: vi.fn(),
      delete: vi.fn(async () => undefined),
      list: vi.fn(),
    };
    const store = new R2BlobStore(bucket);

    await store.deleteMany(['objects/one', 'objects/two', 'objects/one']);

    expect(bucket.delete).toHaveBeenCalledOnce();
    expect(bucket.delete).toHaveBeenCalledWith(['objects/one', 'objects/two']);
  });

  it('returns R2 object streams without reading the full object', async () => {
    const body = streamFromChunks([new TextEncoder().encode('streamed')]);
    const object = {
      body,
      arrayBuffer: vi.fn(async () => {
        throw new Error('arrayBuffer should not be used when R2 exposes a body stream');
      }),
    };
    const bucket: R2BucketBinding = {
      put: vi.fn(),
      get: vi.fn().mockResolvedValue(object),
      delete: vi.fn(),
      list: vi.fn(),
    };
    const store = new R2BlobStore(bucket);

    await expect(store.getStream('objects/test.txt')).resolves.toBe(body);
    expect(object.arrayBuffer).not.toHaveBeenCalled();
  });
});

describe('R2 blob adapter in workerd', () => {
  it('uses the production R2 blob adapter against a local R2 binding', async () => {
    const store = new R2BlobStore(env.PROVON_BLOB_BUCKET);
    const result = await store.put({ key: 'test/platform/blob.txt', body: 'provon' });

    expect(result).toMatchObject({ key: 'test/platform/blob.txt', sizeBytes: 6 });

    const stored = await store.get(result.key);
    if (stored === null) throw new Error('R2 object missing after put');
    const storedText =
      typeof stored === 'string' ? stored : new TextDecoder().decode(new Uint8Array(stored));
    expect(storedText).toBe('provon');

    const listed: Array<{ key: string }> = [];
    for await (const entry of store.listPrefix('test/platform/')) {
      listed.push(entry);
    }
    expect(listed).toEqual([{ key: 'test/platform/blob.txt' }]);
  });
});

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function streamText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(output);
}

function copyBytes(value: Uint8Array): Uint8Array {
  return new Uint8Array(value);
}
