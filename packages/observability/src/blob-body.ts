import type { BlobBody, BlobStore } from './blob-store.js';

export function blobBodyToReadableStream(body: BlobBody): ReadableStream<Uint8Array> {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

export function jsonBlobBody(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export async function getBlobBodyStream(
  blobStore: BlobStore,
  key: string,
): Promise<ReadableStream<Uint8Array> | null> {
  if (blobStore.getStream) return blobStore.getStream(key);
  const body = await blobStore.get(key);
  return body === null ? null : blobBodyToReadableStream(body);
}
