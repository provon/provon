import { blobBodyToReadableStream } from '@provon/observability/blob-body';
import { StableContentHasher, stableBlobFingerprint } from '@provon/observability/blob-fingerprint';
import {
  type BlobBody,
  type BlobPutInput,
  type BlobPutResult,
  type BlobPutStreamInput,
  type BlobStore,
} from '@provon/observability/blob-store';

export interface R2BucketBinding {
  put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array>,
  ): Promise<unknown>;
  createMultipartUpload?(key: string): Promise<R2MultipartUploadBinding>;
  get(key: string): Promise<R2ObjectBodyBinding | null>;
  delete(keys: string | string[]): Promise<void>;
  list(opts?: { prefix?: string; cursor?: string }): Promise<{
    objects: Array<{ key: string }>;
    truncated?: boolean;
    cursor?: string;
  }>;
}

export interface R2MultipartUploadBinding {
  uploadPart(
    partNumber: number,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array>,
  ): Promise<R2UploadedPartBinding>;
  complete(parts: R2UploadedPartBinding[]): Promise<unknown>;
  abort(): Promise<void>;
}

export interface R2UploadedPartBinding {
  partNumber: number;
  etag: string;
}

export interface R2ObjectBodyBinding {
  body?: ReadableStream<Uint8Array> | null;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export class R2BlobStore implements BlobStore {
  constructor(private readonly bucket: R2BucketBinding) {}

  async put(input: BlobPutInput): Promise<BlobPutResult> {
    const body = input.body;
    await this.bucket.put(input.key, body);
    return {
      key: input.key,
      sizeBytes: blobBodySize(body),
      contentHash: stableBlobFingerprint(body),
    };
  }

  async putStream(input: BlobPutStreamInput): Promise<BlobPutResult> {
    if (input.sizeBytes === undefined) {
      return putMultipartStream(this.bucket, input.key, input.body);
    }

    const metered = meteredReadableStream(input.body);
    const fixed = fixedLengthReadableStream(metered.body, input.sizeBytes);
    try {
      await this.bucket.put(input.key, fixed.body);
      await fixed.completion;
    } catch (error) {
      await fixed.body.cancel(error).catch(() => undefined);
      await fixed.completion.catch(() => undefined);
      void metered.result.catch(() => {});
      throw error;
    }
    const result = await metered.result;
    return {
      key: input.key,
      sizeBytes: result.sizeBytes,
      contentHash: result.contentHash,
    };
  }

  async get(key: string): Promise<BlobBody | null> {
    const object = await this.bucket.get(key);
    if (!object) return null;
    return new Uint8Array(await object.arrayBuffer());
  }

  async getStream(key: string): Promise<ReadableStream<Uint8Array> | null> {
    const object = await this.bucket.get(key);
    if (!object) return null;
    if (object.body) return object.body;
    return blobBodyToReadableStream(new Uint8Array(await object.arrayBuffer()));
  }

  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }

  async deleteMany(keys: readonly string[]): Promise<void> {
    const uniqueKeys = [...new Set(keys.filter(Boolean))];
    for (let offset = 0; offset < uniqueKeys.length; offset += R2_DELETE_BATCH_SIZE) {
      await this.bucket.delete(uniqueKeys.slice(offset, offset + R2_DELETE_BATCH_SIZE));
    }
  }

  async *listPrefix(prefix: string) {
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
      for (const object of page.objects) yield { key: object.key };
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }

  async deletePrefix(prefix: string) {
    let deleted = 0;
    const keys: string[] = [];
    for await (const object of this.listPrefix(prefix)) {
      keys.push(object.key);
      if (keys.length >= 100) {
        await this.deleteMany(keys.splice(0));
        deleted += 100;
      }
    }
    if (keys.length > 0) {
      const count = keys.length;
      await this.deleteMany(keys);
      deleted += count;
    }
    return { deleted };
  }
}

const R2_MULTIPART_PART_BYTES = 5 * 1024 * 1024;
const R2_DELETE_BATCH_SIZE = 1_000;

export function resolveR2BlobStore(env: {
  PROVON_BLOB_BUCKET?: R2BucketBinding;
}): R2BlobStore | undefined {
  return env.PROVON_BLOB_BUCKET ? new R2BlobStore(env.PROVON_BLOB_BUCKET) : undefined;
}

function blobBodySize(body: BlobBody): number {
  return typeof body === 'string' ? new TextEncoder().encode(body).byteLength : body.byteLength;
}

async function putMultipartStream(
  bucket: R2BucketBinding,
  key: string,
  source: ReadableStream<Uint8Array>,
): Promise<BlobPutResult> {
  const reader = source.getReader();
  const hasher = new StableContentHasher();
  const uploadedParts: R2UploadedPartBinding[] = [];
  let upload: R2MultipartUploadBinding | undefined;
  let part = new Uint8Array(R2_MULTIPART_PART_BYTES);
  let partBytes = 0;
  let partNumber = 1;
  let sizeBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength === 0) continue;
      if (!upload) {
        if (!bucket.createMultipartUpload) {
          throw new Error('R2 multipart upload is required for streams with unknown length');
        }
        upload = await bucket.createMultipartUpload(key);
      }
      sizeBytes += value.byteLength;
      hasher.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        const copied = Math.min(R2_MULTIPART_PART_BYTES - partBytes, value.byteLength - offset);
        part.set(value.subarray(offset, offset + copied), partBytes);
        partBytes += copied;
        offset += copied;
        if (partBytes !== R2_MULTIPART_PART_BYTES) continue;
        uploadedParts.push(await upload.uploadPart(partNumber, part));
        partNumber += 1;
        part = new Uint8Array(R2_MULTIPART_PART_BYTES);
        partBytes = 0;
      }
    }
    if (!upload) {
      await bucket.put(key, new Uint8Array());
      return { key, sizeBytes: 0, contentHash: hasher.digest() };
    }
    if (partBytes > 0) {
      uploadedParts.push(await upload.uploadPart(partNumber, part.subarray(0, partBytes)));
    }
    await upload.complete(uploadedParts);
    return { key, sizeBytes, contentHash: hasher.digest() };
  } catch (error) {
    await upload?.abort().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function fixedLengthReadableStream(
  source: ReadableStream<Uint8Array>,
  sizeBytes: number,
): {
  body: ReadableStream<Uint8Array>;
  completion: Promise<void>;
} {
  const ctor = (
    globalThis as unknown as {
      FixedLengthStream?: new (expectedLength: number) => {
        readable: ReadableStream<Uint8Array>;
        writable: WritableStream<Uint8Array>;
      };
    }
  ).FixedLengthStream;
  if (!ctor) return { body: source, completion: Promise.resolve() };

  const fixed = new ctor(sizeBytes);
  return {
    body: fixed.readable,
    completion: source.pipeTo(fixed.writable),
  };
}

function meteredReadableStream(source: ReadableStream<Uint8Array>): {
  body: ReadableStream<Uint8Array>;
  result: Promise<{ sizeBytes: number; contentHash: string }>;
} {
  const reader = source.getReader();
  const hasher = new StableContentHasher();
  let sizeBytes = 0;
  let settled = false;
  let resolveResult!: (value: { sizeBytes: number; contentHash: string }) => void;
  let rejectResult!: (reason: unknown) => void;
  const result = new Promise<{ sizeBytes: number; contentHash: string }>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  const settle = (error?: unknown) => {
    if (settled) return;
    settled = true;
    reader.releaseLock();
    if (error) {
      rejectResult(error);
      return;
    }
    resolveResult({ sizeBytes, contentHash: hasher.digest() });
  };

  return {
    body: new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            settle();
            return;
          }
          sizeBytes += value.byteLength;
          hasher.update(value);
          controller.enqueue(value);
        } catch (error) {
          controller.error(error);
          settle(error);
        }
      },
      cancel(reason) {
        void reader.cancel(reason).catch(() => {});
        settle(reason ?? new Error('R2 stream upload was cancelled'));
      },
    }),
    result,
  };
}
