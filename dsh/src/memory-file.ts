import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  createMemoryDocument,
  memoryFingerprint,
  parseMemoryDocument,
  removeMemoryEntry,
  upsertMemoryEntry,
  MEMORY_DOCUMENT_FILENAME,
  type MemoryDocumentEntry,
  type MemoryEntryInput,
} from '@provon/memory';
import type { Logger } from './dsh-types.js';

/**
 * Filesystem adapter for the file-first memory loop. The markdown semantics
 * live in @provon/memory; this module only resolves paths, reads bytes, and
 * performs atomic, serialized writes so concurrent agent/command updates never
 * truncate MEMORY.md.
 */

/** Resolve the document path from the session cwd and config value. */
export function resolveMemoryFilePath(
  cwd: string | undefined,
  configured: string | undefined,
): string | undefined {
  const value = configured?.trim() || MEMORY_DOCUMENT_FILENAME;
  if (path.isAbsolute(value)) return value;
  const root = cwd?.trim();
  if (!root) return undefined;
  return path.resolve(root, value);
}

/**
 * A non-ENOENT read failure (permissions, I/O). It must never be treated as an
 * absent document: doing so would let a write replace an unreadable file and
 * let sync tombstone every fingerprint it could not read.
 */
export class MemoryFileReadError extends Error {
  constructor(
    readonly filePath: string,
    readonly causeError: unknown,
  ) {
    super(`Could not read memory file ${filePath}: ${errorMessage(causeError)}`);
    this.name = 'MemoryFileReadError';
  }
}

export interface RememberResult {
  path: string;
  /** True when an identical (kind, content) entry already existed. */
  duplicate: boolean;
  fingerprint: string;
  entry: MemoryDocumentEntry | null;
}

export interface ForgetResult {
  path: string;
  removed: boolean;
  fingerprint: string;
}

/**
 * Per-path operation chains serialize the whole read-modify-write critical
 * section inside this process so concurrent remembers cannot lose updates
 * (serializing only the final rename would still let two callers compute from
 * the same base text). Cross-process callers additionally take
 * {@link withDocumentLock}.
 */
const operationChains = new Map<string, Promise<void>>();
let tempCounter = 0;

function enqueueWrite<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const previous = operationChains.get(filePath) ?? Promise.resolve();
  const result = previous.then(task, task);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  operationChains.set(filePath, tail);
  void tail.then(() => {
    if (operationChains.get(filePath) === tail) operationChains.delete(filePath);
  });
  return result;
}

const LOCK_RETRY_MS = 25;
// The critical section is one small read-modify-write; a live owner that holds
// the lock this long is stalled, and we never steal a lock whose PID is alive.
const LOCK_TIMEOUT_MS = 15_000;
/** A dead owner's lock is reclaimed once older than this (below the timeout). */
const LOCK_STALE_MS = 5_000;

export interface DocumentLockTimings {
  retryMs: number;
  timeoutMs: number;
  staleMs: number;
}

const DEFAULT_LOCK_TIMINGS: DocumentLockTimings = {
  retryMs: LOCK_RETRY_MS,
  timeoutMs: LOCK_TIMEOUT_MS,
  staleMs: LOCK_STALE_MS,
};

interface LockFileContents {
  pid: number;
  token: string;
  at: number;
}

/**
 * Cross-process mutual exclusion for one MEMORY.md read-modify-write section.
 * The lock is an O_EXCL lock file next to the document; a crashed owner leaves
 * it behind and it is reclaimed only once stale and its PID is dead. The token
 * prevents a delayed owner from unlinking a lock a successor already created.
 */
export async function withDocumentLock<T>(
  filePath: string,
  task: () => Promise<T>,
  timings: DocumentLockTimings = DEFAULT_LOCK_TIMINGS,
): Promise<T> {
  const lockPath = `${filePath}.lock`;
  await mkdir(path.dirname(filePath), { recursive: true });
  const token = randomUUID();
  const deadline = Date.now() + timings.timeoutMs;

  for (;;) {
    try {
      const handle = await open(lockPath, 'wx', 0o600);
      try {
        const contents: LockFileContents = { pid: process.pid, token, at: Date.now() };
        await handle.writeFile(JSON.stringify(contents), 'utf8');
      } finally {
        await handle.close();
      }
      break;
    } catch (error) {
      if (!isNodeError(error) || error.code !== 'EEXIST') throw error;
      await reclaimStaleLock(lockPath, timings.staleMs);
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for the memory file lock: ${lockPath}`);
      }
      await new Promise((resolve) => setTimeout(resolve, timings.retryMs));
    }
  }

  try {
    return await task();
  } finally {
    await releaseLock(lockPath, token);
  }
}

async function reclaimStaleLock(lockPath: string, staleMs: number): Promise<void> {
  try {
    const [stats, raw] = await Promise.all([
      stat(lockPath),
      readFile(lockPath, 'utf8').catch(() => null),
    ]);
    if (Date.now() - stats.mtimeMs < staleMs) return;
    const parsed = parseLockContents(raw);
    if (parsed && isProcessAlive(parsed.pid)) return;
    await rm(lockPath, { force: true });
  } catch {
    // The lock may have vanished or changed owner; the acquire loop retries.
  }
}

async function releaseLock(lockPath: string, token: string): Promise<void> {
  try {
    const raw = await readFile(lockPath, 'utf8');
    if (parseLockContents(raw)?.token === token) await rm(lockPath, { force: true });
  } catch {
    // Already removed or replaced by a successor; nothing to do.
  }
}

function parseLockContents(raw: string | null): LockFileContents | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<LockFileContents>;
    if (typeof value.pid === 'number' && typeof value.token === 'string') {
      return { pid: value.pid, token: value.token, at: value.at ?? 0 };
    }
  } catch {
    // Fall through: legacy/garbage lock contents carry no usable owner.
  }
  return null;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return isNodeError(error) && error.code === 'EPERM';
  }
}

export class MemoryFileStore {
  constructor(
    private readonly filePath: string,
    private readonly logger?: Pick<Logger, 'warn' | 'debug'>,
  ) {}

  get path(): string {
    return this.filePath;
  }

  /** Entries currently parseable from the document; empty when absent. */
  async listEntries(): Promise<MemoryDocumentEntry[]> {
    const text = await this.readText();
    if (text === null) return [];
    return parseMemoryDocument(text).entries;
  }

  /**
   * Read the document. Returns null only when it does not exist; every other
   * failure throws {@link MemoryFileReadError} so callers never confuse an
   * unreadable file with an empty one.
   */
  async readText(): Promise<string | null> {
    try {
      return await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') return null;
      this.logger?.warn?.(`Provon memory file read failed: ${errorMessage(error)}`);
      throw new MemoryFileReadError(this.filePath, error);
    }
  }

  /** Insert or refresh one entry; creates the canonical document on first use. */
  remember(input: MemoryEntryInput, now: number = Date.now()): Promise<RememberResult> {
    return enqueueWrite(this.filePath, () =>
      withDocumentLock(this.filePath, async () => {
        const existing = await this.readText();
        const seed =
          existing === null || existing.trim() === '' ? createMemoryDocument(now) : existing;
        const before = parseMemoryDocument(seed).entries;
        const fingerprint = memoryFingerprint(input.kind, input.content);
        const duplicate = before.some(
          (entry) => entry.kind === input.kind && entry.fingerprint === fingerprint,
        );

        const next = upsertMemoryEntry(seed, input, now);
        await this.writeAtomic(next);

        const after = parseMemoryDocument(next).entries;
        const entry = after.find((candidate) => candidate.fingerprint === fingerprint) ?? null;
        return { path: this.filePath, duplicate, fingerprint, entry };
      }),
    );
  }

  /** Remove one entry by fingerprint (bullet plus anchor). */
  forget(fingerprint: string): Promise<ForgetResult> {
    return enqueueWrite(this.filePath, () =>
      withDocumentLock(this.filePath, async () => {
        const existing = await this.readText();
        if (existing === null) return { path: this.filePath, removed: false, fingerprint };
        const present = parseMemoryDocument(existing).entries.some(
          (entry) => entry.fingerprint === fingerprint,
        );
        if (!present) return { path: this.filePath, removed: false, fingerprint };
        await this.writeAtomic(removeMemoryEntry(existing, fingerprint));
        return { path: this.filePath, removed: true, fingerprint };
      }),
    );
  }

  private async writeAtomic(text: string): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.tmp-${process.pid}-${(tempCounter += 1)}`;
    try {
      await writeFile(temp, text, { encoding: 'utf8', mode: 0o644 });
      await rename(temp, this.filePath);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === 'object' && error !== null && 'code' in error;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
