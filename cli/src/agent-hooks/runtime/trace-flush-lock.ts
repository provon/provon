// Per-conversation/target lock for trace reconciliation. The concrete atomic
// recovery algorithm lives in directory-lock.ts so checkpoint writers can use
// the same safe primitive.

import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tryAcquireDirectoryLock, type DirectoryLock } from './directory-lock.js';

export interface TraceFlushLock {
  release: () => void;
}

export interface AcquireTraceFlushLockInput {
  checkpointFilePath: string;
  conversationId: string;
  targetKey?: string;
  now?: () => number;
  staleMs?: number;
}

export function acquireTraceFlushLock(input: AcquireTraceFlushLockInput): TraceFlushLock | null {
  const lockName = createHash('sha256')
    .update([input.conversationId, input.targetKey ?? ''].join('\0'))
    .digest('hex');
  const lockRoot = join(dirname(input.checkpointFilePath), 'trace-flush-locks');
  mkdirSync(lockRoot, { recursive: true });
  const lockPath = join(lockRoot, `${lockName}.lock`);
  const lock: DirectoryLock | null = tryAcquireDirectoryLock(lockPath, {
    ...(input.now ? { now: input.now } : {}),
    ...(input.staleMs ? { staleMs: input.staleMs } : {}),
  });
  return lock ? { release: lock.release } : null;
}
