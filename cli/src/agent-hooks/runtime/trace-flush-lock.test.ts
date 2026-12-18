import { mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireTraceFlushLock } from './trace-flush-lock.js';

const dirs: string[] = [];

function checkpointFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'provon-lock-'));
  dirs.push(dir);
  return path.join(dir, 'checkpoints.json');
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('acquireTraceFlushLock', () => {
  it('allows one owner and releases for the next contender', () => {
    const file = checkpointFile();
    const first = acquireTraceFlushLock({ checkpointFilePath: file, conversationId: 'c' });
    expect(first).not.toBeNull();
    expect(acquireTraceFlushLock({ checkpointFilePath: file, conversationId: 'c' })).toBeNull();
    first?.release();
    expect(acquireTraceFlushLock({ checkpointFilePath: file, conversationId: 'c' })).not.toBeNull();
  });

  it('isolates conversation and target namespaces', () => {
    const file = checkpointFile();
    const lock = acquireTraceFlushLock({
      checkpointFilePath: file,
      conversationId: 'c',
      targetKey: 'a',
    });
    expect(lock).not.toBeNull();
    expect(
      acquireTraceFlushLock({ checkpointFilePath: file, conversationId: 'c', targetKey: 'b' }),
    ).not.toBeNull();
    expect(
      acquireTraceFlushLock({ checkpointFilePath: file, conversationId: 'other', targetKey: 'a' }),
    ).not.toBeNull();
  });

  it('recovers a stale lock after the threshold', () => {
    const file = checkpointFile();
    const first = acquireTraceFlushLock({
      checkpointFilePath: file,
      conversationId: 'c',
      staleMs: 100,
    });
    expect(first).not.toBeNull();
    const lockDir = path.join(path.dirname(file), 'trace-flush-locks');
    const entries = readdirSync(lockDir);
    const lockPath = path.join(lockDir, entries[0]!);
    const oldTime = Date.now() - 10_000;
    utimesSync(lockPath, new Date(oldTime), new Date(oldTime));

    const recovered = acquireTraceFlushLock({
      checkpointFilePath: file,
      conversationId: 'c',
      staleMs: 100,
    });
    expect(recovered).not.toBeNull();
    first?.release();
    recovered?.release();
  });
});
