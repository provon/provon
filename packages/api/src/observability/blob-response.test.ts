import { describe, expect, it, vi } from 'vitest';
import type { BlobStore } from '@provon/observability/blob-store';
import { readBlobResponseBody } from './blob-response.js';

describe('readBlobResponseBody', () => {
  it('uses getStream without falling back to get', async () => {
    const stream = new ReadableStream<Uint8Array>();
    const store = {
      put: vi.fn(),
      get: vi.fn(),
      getStream: vi.fn().mockResolvedValue(stream),
    } as unknown as BlobStore;

    await expect(readBlobResponseBody(store, 'objects/export.csv')).resolves.toBe(stream);
    expect(store.getStream).toHaveBeenCalledWith('objects/export.csv');
    expect(store.get).not.toHaveBeenCalled();
  });

  it('falls back to get when streaming is unavailable', async () => {
    const body = new TextEncoder().encode('fallback');
    const store = {
      put: vi.fn(),
      get: vi.fn().mockResolvedValue(body),
    } as unknown as BlobStore;

    const stream = await readBlobResponseBody(store, 'objects/export.csv');
    expect(await new Response(stream).text()).toBe('fallback');
    expect(store.get).toHaveBeenCalledWith('objects/export.csv');
  });
});
