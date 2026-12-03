import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalFilesystemBlobStore } from './blob-store.js';

describe('LocalFilesystemBlobStore', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    tempDirs.length = 0;
  });

  it('stores and reads safe blob keys under the configured root', async () => {
    const root = await tempRoot();
    const store = new LocalFilesystemBlobStore(join(root, 'blobs'));
    const body = new Uint8Array([1, 2, 3]);

    await store.put({
      key: 'projects/project_test/blobs/1970/01/01/trace-attachments/attachment_1',
      body,
    });

    await expect(
      store.get('projects/project_test/blobs/1970/01/01/trace-attachments/attachment_1'),
    ).resolves.toEqual(body);
  });

  it('returns a readable stream for stored blobs', async () => {
    const root = await tempRoot();
    const store = new LocalFilesystemBlobStore(join(root, 'blobs'));
    const key = 'projects/project_test/blobs/1970/01/01/data-export/export_1.csv';
    const body = new TextEncoder().encode('a,b\n1,2\n');

    await store.put({
      key,
      body,
    });

    const stream = await store.getStream(key);
    expect(stream).not.toBeNull();
    await expect(readStreamBytes(stream!)).resolves.toEqual(body);
  });

  it('streams blob writes through a temporary file before publishing the final key', async () => {
    const root = await tempRoot();
    const store = new LocalFilesystemBlobStore(join(root, 'blobs'));
    const key = 'projects/project_test/blobs/1970/01/01/otlp-staging/job_1.json';
    const body = new TextEncoder().encode('{"resourceSpans":[]}');

    const result = await store.putStream({
      key,
      body: chunkedStream(['{"resource', 'Spans":[]}']),
    });

    expect(result).toMatchObject({ key, sizeBytes: body.byteLength });
    await expect(store.get(key)).resolves.toEqual(body);
  });

  it('cleans up temporary files when a buffered blob cannot be published', async () => {
    const root = await tempRoot();
    const blobRoot = join(root, 'blobs');
    const store = new LocalFilesystemBlobStore(blobRoot);
    const key = 'projects/project_test/blobs/reserved';
    const destination = join(blobRoot, key);
    await mkdir(destination, { recursive: true });

    await expect(store.put({ key, body: 'data' })).rejects.toBeDefined();
    await expect(store.getStream(key)).rejects.toThrow('blob path is not a regular file');

    await expect(readdir(join(blobRoot, 'projects/project_test/blobs'))).resolves.toEqual([
      'reserved',
    ]);
  });

  it('rejects failed input streams without publishing partial blobs or leaking process errors', async () => {
    const root = await tempRoot();
    const store = new LocalFilesystemBlobStore(join(root, 'blobs'));
    const prefix = 'projects/project_test/blobs/1970/01/01/otlp-staging/';
    const key = `${prefix}job_oversized.json`;

    const processErrors = await captureProcessErrors(async () => {
      await expect(
        store.putStream({
          key,
          body: failingStream(['{"resourceSpans":['], new Error('payload too large')),
        }),
      ).rejects.toThrow('payload too large');
    });

    expect(processErrors).toEqual([]);
    await expect(store.get(key)).resolves.toBeNull();
    await expect(collectKeys(store.listPrefix(prefix))).resolves.toEqual([]);
  });

  it('rejects a stream whose declared size does not match without publishing it', async () => {
    const root = await tempRoot();
    const store = new LocalFilesystemBlobStore(join(root, 'blobs'));
    const key = 'projects/project_test/blobs/1970/01/01/otlp-staging/job_size_mismatch.json';

    await expect(
      store.putStream({ key, body: chunkedStream(['1234']), sizeBytes: 3 }),
    ).rejects.toThrow('blob stream size mismatch');
    await expect(store.get(key)).resolves.toBeNull();
  });

  it('rejects reads and writes through symbolic links inside the blob root', async () => {
    const root = await tempRoot();
    const blobRoot = join(root, 'blobs');
    const outside = join(root, 'outside');
    await mkdir(blobRoot, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'secret.txt'), 'outside');
    await symlink(outside, join(blobRoot, 'linked'));
    const store = new LocalFilesystemBlobStore(blobRoot);

    await expect(store.get('linked/secret.txt')).rejects.toThrow('symbolic link');
    await expect(store.put({ key: 'linked/overwrite.txt', body: 'bad' })).rejects.toThrow(
      'symbolic link',
    );
    await expect(readFile(join(outside, 'secret.txt'), 'utf8')).resolves.toBe('outside');
  });

  it('cleans abandoned atomic-write temporary files during initialization', async () => {
    const root = await tempRoot();
    const blobRoot = join(root, 'blobs');
    const nested = join(blobRoot, 'projects/project_test');
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, '.123e4567-e89b-12d3-a456-426614174000.tmp'), 'partial');
    await writeFile(join(nested, '.keep.tmp'), 'user file');
    const store = new LocalFilesystemBlobStore(blobRoot);

    await store.initialize();

    await expect(readdir(nested)).resolves.toEqual(['.keep.tmp']);
  });

  it('lists and deletes blobs by safe logical prefix', async () => {
    const root = await tempRoot();
    const store = new LocalFilesystemBlobStore(join(root, 'blobs'));
    const prefix = 'projects/project_test/blobs/1970/01/01/trace-attachments/';
    const firstKey = `${prefix}attachment_1`;
    const secondKey = `${prefix}attachment_2`;
    const retainedKey =
      'projects/project_test/blobs/1970/01/02/trace-attachments/retained_attachment';

    for (const [key, body] of [
      [firstKey, new Uint8Array([1])],
      [secondKey, new Uint8Array([2])],
      [retainedKey, new Uint8Array([3])],
    ] as const) {
      await store.put({
        key,
        body,
      });
    }

    await expect(collectKeys(store.listPrefix(prefix))).resolves.toEqual([firstKey, secondKey]);

    await expect(store.deletePrefix(prefix)).resolves.toEqual({ deleted: 2 });
    await expect(store.get(firstKey)).resolves.toBeNull();
    await expect(store.get(secondKey)).resolves.toBeNull();
    await expect(store.get(retainedKey)).resolves.toEqual(new Uint8Array([3]));
  });

  it('does not read or write keys that escape the configured root', async () => {
    const root = await tempRoot();
    const outsidePath = join(root, 'outside.txt');
    await writeFile(outsidePath, 'outside');
    const store = new LocalFilesystemBlobStore(join(root, 'blobs'));

    await expect(store.get('../outside.txt')).rejects.toThrow('invalid blob key');
    await expect(
      store.put({
        key: '../outside.txt',
        body: 'overwrite',
      }),
    ).rejects.toThrow('invalid blob key');

    await expect(readFile(outsidePath, 'utf8')).resolves.toBe('outside');
  });

  it('rejects absolute paths and malformed logical keys', async () => {
    const root = await tempRoot();
    const store = new LocalFilesystemBlobStore(join(root, 'blobs'));

    await expect(store.get('/etc/passwd')).rejects.toThrow('invalid blob key');
    await expect(store.getStream('projects//project_test/blob')).rejects.toThrow(
      'invalid blob key',
    );
    await expect(store.delete('../outside.txt')).rejects.toThrow('invalid blob key');
    await expect(
      store.put({
        key: 'projects//project_test/blob',
        body: 'bad',
      }),
    ).rejects.toThrow('invalid blob key');
  });

  it('treats only ENOENT as a missing blob', async () => {
    const root = await tempRoot();
    const store = new LocalFilesystemBlobStore(join(root, 'blobs'));
    const missing = 'projects/project_test/blobs/missing';

    await expect(store.get(missing)).resolves.toBeNull();
    await expect(store.getStream(missing)).resolves.toBeNull();
    await expect(store.delete(missing)).resolves.toBeUndefined();

    await store.put({ key: 'blocked', body: 'not a directory' });
    await expect(store.get('blocked/child')).rejects.toMatchObject({ code: 'ENOTDIR' });
    await expect(store.getStream('blocked/child')).rejects.toMatchObject({ code: 'ENOTDIR' });
    await expect(store.delete('blocked/child')).rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  async function tempRoot(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'provon-blob-store-'));
    tempDirs.push(dir);
    return dir;
  }

  async function collectKeys(entries: AsyncIterable<{ key: string }>): Promise<string[]> {
    const keys: string[] = [];
    for await (const entry of entries) keys.push(entry.key);
    return keys;
  }

  async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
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
    return output;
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

  function failingStream(chunks: string[], error: Error): ReadableStream<Uint8Array> {
    const encoded = chunks.map((chunk) => new TextEncoder().encode(chunk));
    let index = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = encoded[index];
        if (chunk) {
          index += 1;
          controller.enqueue(chunk);
          return;
        }
        controller.error(error);
      },
    });
  }

  async function captureProcessErrors(action: () => Promise<void>): Promise<string[]> {
    const errors: string[] = [];
    const onUncaught = (error: unknown) => {
      errors.push(errorMessage(error));
    };
    const onUnhandled = (reason: unknown) => {
      errors.push(errorMessage(reason));
    };
    process.on('uncaughtException', onUncaught);
    process.on('unhandledRejection', onUnhandled);
    try {
      await action();
      await delay(50);
      return errors;
    } finally {
      process.off('uncaughtException', onUncaught);
      process.off('unhandledRejection', onUnhandled);
    }
  }

  function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
});
