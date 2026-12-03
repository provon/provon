import { randomUUID } from 'node:crypto';
import { createWriteStream, type Dirent } from 'node:fs';
import { mkdir, lstat, open, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StableContentHasher, stableBlobFingerprint } from '@provon/observability/blob-fingerprint';
import {
  type BlobBody,
  type BlobDeletePrefixResult,
  type BlobListEntry,
  type BlobPutInput,
  type BlobPutResult,
  type BlobPutStreamInput,
  type BlobStore,
} from '@provon/observability/blob-store';

export class LocalFilesystemBlobStore implements BlobStore {
  private readonly rootPath: string;

  constructor(root: string) {
    this.rootPath = resolve(root);
  }

  async initialize(): Promise<void> {
    await mkdir(this.rootPath, { recursive: true });
    await this.assertDirectoryNotSymlink(this.rootPath);
    await this.removeTemporaryFiles(this.rootPath);
  }

  async put(input: BlobPutInput): Promise<BlobPutResult> {
    const body = input.body;
    const filePath = this.pathForKey(input.key);
    await this.ensureSafeParent(filePath);
    await writeBlobAtomically(filePath, (tempPath) => writeFile(tempPath, body, { flag: 'wx' }));
    return {
      key: input.key,
      sizeBytes: blobBodySize(body),
      contentHash: stableBlobFingerprint(body),
    };
  }

  async putStream(input: BlobPutStreamInput): Promise<BlobPutResult> {
    const filePath = this.pathForKey(input.key);
    await this.ensureSafeParent(filePath);
    const hasher = new StableContentHasher();
    let sizeBytes = 0;
    const hashChunks = new Transform({
      transform(chunk: Buffer | Uint8Array, _encoding, callback) {
        sizeBytes += chunk.byteLength;
        hasher.update(chunk);
        callback(null, chunk);
      },
    });

    await writeBlobAtomically(filePath, async (tempPath) => {
      await pipeline(
        webStreamChunks(input.body),
        hashChunks,
        createWriteStream(tempPath, { flags: 'wx' }),
      );
      if (input.sizeBytes !== undefined && input.sizeBytes !== sizeBytes) {
        throw new Error(
          `blob stream size mismatch: expected ${input.sizeBytes}, received ${sizeBytes}`,
        );
      }
    });

    return {
      key: input.key,
      sizeBytes,
      contentHash: hasher.digest(),
    };
  }

  async get(key: string): Promise<BlobBody | null> {
    const filePath = this.pathForKey(key);
    await this.assertSafeExistingPath(filePath);
    try {
      return new Uint8Array(await readFile(filePath));
    } catch (error) {
      if (isFileNotFoundError(error)) return null;
      throw error;
    }
  }

  async getStream(key: string): Promise<ReadableStream<Uint8Array> | null> {
    const filePath = this.pathForKey(key);
    await this.assertSafeExistingPath(filePath);
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(filePath, 'r');
      const fileStat = await handle.stat();
      if (!fileStat.isFile()) {
        await handle.close();
        handle = undefined;
        throw new Error('blob path is not a regular file');
      }
      const rawStream = handle.readableWebStream({ autoClose: true }) as ReadableStream<Uint8Array>;
      handle = undefined;
      return rawStream.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            controller.enqueue(chunk);
          },
        }),
      );
    } catch (error) {
      if (handle) {
        try {
          await handle.close();
        } catch (closeError) {
          throw new AggregateError([error, closeError], 'Failed to close blob read handle');
        }
      }
      if (isFileNotFoundError(error)) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    const filePath = this.pathForKey(key);
    await this.assertSafeExistingPath(filePath);
    try {
      await unlink(filePath);
    } catch (error) {
      if (!isFileNotFoundError(error)) throw error;
    }
  }

  async *listPrefix(prefix: string): AsyncIterable<BlobListEntry> {
    const scanRoot = this.pathForPrefixScan(prefix);
    await this.assertSafeExistingPath(scanRoot.directoryPath);
    yield* this.listFiles(scanRoot.directoryPath, scanRoot.keyPrefix, scanRoot.matchPrefix);
  }

  async deletePrefix(prefix: string): Promise<BlobDeletePrefixResult> {
    let deleted = 0;
    for await (const entry of this.listPrefix(prefix)) {
      await this.delete(entry.key);
      deleted += 1;
    }
    return { deleted };
  }

  private async removeTemporaryFiles(directoryPath: string): Promise<void> {
    const entries = await readdir(directoryPath, { withFileTypes: true, encoding: 'utf8' });
    for (const entry of entries) {
      const entryPath = resolve(directoryPath, entry.name);
      if (entry.isDirectory()) {
        await this.removeTemporaryFiles(entryPath);
      } else if (entry.isFile() && isTemporaryBlobName(entry.name)) {
        await unlink(entryPath);
      }
    }
  }

  private async ensureSafeParent(filePath: string): Promise<void> {
    await mkdir(this.rootPath, { recursive: true });
    await this.assertDirectoryNotSymlink(this.rootPath);
    const relativeParent = relative(this.rootPath, dirname(filePath));
    let current = this.rootPath;
    for (const segment of relativeParent.split('/').filter(Boolean)) {
      current = resolve(current, segment);
      try {
        const entry = await lstat(current);
        if (entry.isSymbolicLink() || !entry.isDirectory()) {
          throw new Error('blob path traverses a symbolic link or non-directory');
        }
      } catch (error) {
        if (!isFileNotFoundError(error)) throw error;
        await mkdir(current);
      }
    }
    await this.assertFinalPathNotSymlink(filePath);
  }

  private async assertSafeExistingPath(filePath: string): Promise<void> {
    try {
      await this.assertDirectoryNotSymlink(this.rootPath);
    } catch (error) {
      if (isFileNotFoundError(error)) return;
      throw error;
    }
    const relativePath = relative(this.rootPath, filePath);
    let current = this.rootPath;
    for (const segment of relativePath.split('/').filter(Boolean)) {
      current = resolve(current, segment);
      try {
        const entry = await lstat(current);
        if (entry.isSymbolicLink()) throw new Error('blob path traverses a symbolic link');
      } catch (error) {
        if (isFileNotFoundError(error)) return;
        throw error;
      }
    }
  }

  private async assertDirectoryNotSymlink(path: string): Promise<void> {
    const entry = await lstat(path);
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error('blob root or parent is not a real directory');
    }
  }

  private async assertFinalPathNotSymlink(path: string): Promise<void> {
    try {
      const entry = await lstat(path);
      if (entry.isSymbolicLink()) throw new Error('blob destination is a symbolic link');
    } catch (error) {
      if (!isFileNotFoundError(error)) throw error;
    }
  }

  private pathForKey(key: string): string {
    if (!isSafeBlobKey(key)) {
      throw new Error('invalid blob key');
    }
    const filePath = resolve(this.rootPath, key);
    const relativePath = relative(this.rootPath, filePath);
    // Blob keys are logical object names, not filesystem paths. Keep every
    // operation inside the configured blob root even if a caller supplies a
    // malformed or future-untrusted key.
    if (relativePath === '' || relativePath.startsWith('..') || isAbsolute(relativePath)) {
      throw new Error('blob key escapes storage root');
    }
    return filePath;
  }

  private pathForPrefixScan(prefix: string): {
    directoryPath: string;
    keyPrefix: string;
    matchPrefix: string;
  } {
    if (!isSafeBlobPrefix(prefix)) {
      throw new Error('invalid blob prefix');
    }

    const prefixKey = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
    const segments = prefixKey.split('/');
    const directorySegments = prefix.endsWith('/') ? segments : segments.slice(0, -1);
    const keyPrefix = directorySegments.join('/');
    const directoryPath =
      directorySegments.length > 0
        ? this.pathForDirectorySegments(directorySegments)
        : this.rootPath;
    return { directoryPath, keyPrefix, matchPrefix: prefix };
  }

  private pathForDirectorySegments(segments: readonly string[]): string {
    const directoryPath = resolve(this.rootPath, ...segments);
    const relativePath = relative(this.rootPath, directoryPath);
    if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
      throw new Error('blob prefix escapes storage root');
    }
    return directoryPath;
  }

  private async *listFiles(
    directoryPath: string,
    keyPrefix: string,
    matchPrefix: string,
  ): AsyncIterable<BlobListEntry> {
    let entries: Dirent<string>[];
    try {
      entries = await readdir(directoryPath, { withFileTypes: true, encoding: 'utf8' });
    } catch (error) {
      if (isNoListableDirectoryError(error)) return;
      throw error;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!isSafeBlobPathSegment(entry.name)) continue;
      const key = keyPrefix ? `${keyPrefix}/${entry.name}` : entry.name;
      const entryPath = resolve(directoryPath, entry.name);
      if (entry.isDirectory()) {
        yield* this.listFiles(entryPath, key, matchPrefix);
      } else if (entry.isFile() && key.startsWith(matchPrefix)) {
        yield { key };
      }
    }
  }
}

function isTemporaryBlobName(name: string): boolean {
  return /^\.[0-9a-f-]{36}\.tmp$/i.test(name);
}

function isSafeBlobKey(key: string): boolean {
  if (!key || key.includes('\0') || key.includes('\\') || isAbsolute(key)) return false;
  return key
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function isSafeBlobPrefix(prefix: string): boolean {
  if (!prefix || prefix.includes('\0') || prefix.includes('\\') || isAbsolute(prefix)) return false;
  const segments = prefix.split('/');
  return segments.every((segment, index) => {
    if (segment.length === 0) return index === segments.length - 1;
    return segment !== '.' && segment !== '..';
  });
}

function isSafeBlobPathSegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    !segment.includes('\0') &&
    !segment.includes('\\') &&
    segment !== '.' &&
    segment !== '..'
  );
}

function isNoListableDirectoryError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    ((error as { code?: unknown }).code === 'ENOENT' ||
      (error as { code?: unknown }).code === 'ENOTDIR')
  );
}

function isFileNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

async function writeBlobAtomically(
  filePath: string,
  write: (tempPath: string) => Promise<unknown>,
): Promise<void> {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true });
  const tempPath = resolve(directory, `.${randomUUID()}.tmp`);
  try {
    await write(tempPath);
    await syncFile(tempPath);
    await rename(tempPath, filePath);
    await syncDirectory(directory);
  } catch (error) {
    try {
      await unlink(tempPath);
    } catch (cleanupError) {
      if (!isFileNotFoundError(cleanupError)) {
        throw new AggregateError([error, cleanupError], 'Failed to clean up temporary blob file');
      }
    }
    throw error;
  }
}

async function syncFile(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function blobBodySize(body: BlobBody): number {
  return typeof body === 'string' ? new TextEncoder().encode(body).byteLength : body.byteLength;
}

async function* webStreamChunks(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<Uint8Array, void, void> {
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}
