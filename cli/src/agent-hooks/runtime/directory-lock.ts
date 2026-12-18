// Atomic directory locks for short-lived hook processes.
//
// A plain mkdir is the acquisition primitive. Recovery of a stale lock must
// never unlink a path that a contender may have recreated: the stale directory
// is first renamed to a unique claim name. Only the process that wins that
// rename may remove the old directory and create the new lock.

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';

const DEFAULT_STALE_MS = 120_000;

export interface DirectoryLock {
  release: () => void;
}

export interface AcquireDirectoryLockOptions {
  staleMs?: number;
  now?: () => number;
}

export function tryAcquireDirectoryLock(
  lockPath: string,
  options: AcquireDirectoryLockOptions = {},
): DirectoryLock | null {
  const now = options.now ?? Date.now;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;

  if (createLockDirectory(lockPath)) return createOwner(lockPath);

  if (!isStale(lockPath, now(), staleMs)) return null;

  const claimPath = `${lockPath}.stale.${process.pid}.${randomUUID()}`;
  try {
    // Atomic claim: only one contender can rename the stale directory.
    renameSync(lockPath, claimPath);
  } catch {
    return null;
  }
  rmSync(claimPath, { recursive: true, force: true });

  if (!createLockDirectory(lockPath)) return null;
  return createOwner(lockPath);
}

export function acquireDirectoryLockBlocking(
  lockPath: string,
  options: AcquireDirectoryLockOptions & { timeoutMs?: number; retryMs?: number } = {},
): DirectoryLock {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const retryMs = options.retryMs ?? 25;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const lock = tryAcquireDirectoryLock(lockPath, options);
    if (lock) return lock;
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for directory lock: ${lockPath}`);
    }
    sleepSync(retryMs);
  }
}

function createLockDirectory(lockPath: string): boolean {
  try {
    mkdirSync(lockPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

function createOwner(lockPath: string): DirectoryLock {
  const token = randomUUID();
  writeFileSync(`${lockPath}/owner.json`, JSON.stringify({ token, pid: process.pid }), {
    mode: 0o600,
  });
  return {
    release() {
      try {
        const owner = JSON.parse(readFileSync(`${lockPath}/owner.json`, 'utf8')) as {
          token?: unknown;
        };
        if (owner.token !== token) return;
      } catch {
        return;
      }
      rmSync(lockPath, { recursive: true, force: true });
    },
  };
}

function isStale(lockPath: string, currentMs: number, staleMs: number): boolean {
  try {
    return currentMs - statSync(lockPath).mtimeMs > staleMs;
  } catch {
    return true;
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
