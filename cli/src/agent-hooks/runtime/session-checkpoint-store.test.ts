import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSessionCheckpointStore,
  defaultSessionCheckpointPath,
  targetCheckpointKey,
} from './session-checkpoint-store.js';

const dirs: string[] = [];
function tempFile(name = 'checkpoints.json'): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'provon-checkpoint-'));
  dirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('SessionCheckpointStore guard position', () => {
  it('persists cursor and delivered ids across reloads', () => {
    const file = tempFile();
    const store = createSessionCheckpointStore({ filePath: file, now: () => 1000 });
    store.recordGuardDelivered('conv_1', { cursor: 'cur-1', ids: ['a', 'b'] });

    const reloaded = createSessionCheckpointStore({ filePath: file, now: () => 2000 });
    expect(reloaded.loadGuard('conv_1')).toMatchObject({
      cursor: 'cur-1',
      sentIds: ['a', 'b'],
    });
  });

  it('merges ids and keeps the newest cursor without duplicating ids', () => {
    const file = tempFile();
    const store = createSessionCheckpointStore({ filePath: file });
    store.recordGuardDelivered('c', { cursor: 'c1', ids: ['a', 'b'] });
    store.recordGuardDelivered('c', { cursor: 'c2', ids: ['b', 'c'] });

    expect(store.loadGuard('c')?.sentIds).toEqual(['a', 'b', 'c']);
    expect(store.loadGuard('c')?.cursor).toBe('c2');
  });

  it('keeps the previous cursor when an update carries none', () => {
    const file = tempFile();
    const store = createSessionCheckpointStore({ filePath: file });
    store.recordGuardDelivered('c', { cursor: 'c1', ids: ['a'] });
    store.recordGuardDelivered('c', { ids: ['b'] });
    expect(store.loadGuard('c')?.cursor).toBe('c1');
  });

  it('clears a rejected cursor but retains delivered ids and target scope', () => {
    const file = tempFile();
    const store = createSessionCheckpointStore({ filePath: file });
    store.recordGuardDelivered('c', { cursor: 'bad', ids: ['a', 'b'] }, 'key-a');
    store.recordGuardDelivered('c', { cursor: 'good', ids: ['z'] }, 'key-b');

    store.clearGuardCursor('c', 'key-a');

    expect(store.loadGuard('c', 'key-a')).toMatchObject({ sentIds: ['a', 'b'] });
    expect(store.loadGuard('c', 'key-a')?.cursor).toBeUndefined();
    // Other target positions are untouched.
    expect(store.loadGuard('c', 'key-b')?.cursor).toBe('good');
    // Clearing again is a no-op and does not drop ids.
    expect(() => store.clearGuardCursor('c', 'key-a')).not.toThrow();
    expect(store.loadGuard('c', 'key-a')?.sentIds).toEqual(['a', 'b']);
  });

  it('isolates targets by target key', () => {
    const file = tempFile();
    const store = createSessionCheckpointStore({ filePath: file });
    store.recordGuardDelivered('c', { cursor: 'p1', ids: ['a'] }, 'key-a');
    store.recordGuardDelivered('c', { cursor: 'p2', ids: ['b'] }, 'key-b');

    expect(store.loadGuard('c', 'key-a')?.cursor).toBe('p1');
    expect(store.loadGuard('c', 'key-b')?.cursor).toBe('p2');
    expect(store.loadGuard('c')).toBeNull();
  });

  it('returns null for a missing or corrupt file', () => {
    const missing = createSessionCheckpointStore({ filePath: tempFile() });
    expect(missing.loadGuard('nope')).toBeNull();
    expect(missing.loadTrace('nope')).toBeNull();

    const corrupt = tempFile();
    writeFileSync(corrupt, '{not json');
    const store = createSessionCheckpointStore({ filePath: corrupt });
    expect(store.loadGuard('x')).toBeNull();
  });

  it('throws on an unwritable path so callers can degrade (dispatch catches it)', () => {
    const blockedDir = mkdtempSync(path.join(tmpdir(), 'provon-checkpoint-blocked-'));
    dirs.push(blockedDir);
    const blocker = path.join(blockedDir, 'blocker');
    writeFileSync(blocker, 'i am a file');
    const store = createSessionCheckpointStore({
      filePath: path.join(blocker, 'nested', 'state.json'),
    });
    // Loads degrade to empty; writes surface the error for the caller to log.
    expect(store.loadGuard('c')).toBeNull();
    expect(() => store.recordGuardDelivered('c', { cursor: 'x', ids: ['a'] })).toThrow();
    expect(() => store.recordTraceAcked('c', { spanIds: ['s'] })).toThrow();
  });

  it('defaults the state path from XDG/HOME and honors the env override', () => {
    expect(
      defaultSessionCheckpointPath({ XDG_STATE_HOME: '/xdg/state', HOME: '/home/test-user' }),
    ).toBe(path.join('/xdg/state', 'provon', 'session-checkpoints.json'));
    expect(defaultSessionCheckpointPath({ HOME: '/home/test-user' })).toBe(
      path.join('/home/test-user', '.local', 'state', 'provon', 'session-checkpoints.json'),
    );
    expect(defaultSessionCheckpointPath({ PROVON_SESSION_STATE_FILE: '/tmp/x.json' })).toBe(
      '/tmp/x.json',
    );
  });

  it('derives a stable target key from endpoint/project/key', () => {
    const key = targetCheckpointKey({ apiUrl: 'https://a', projectId: 'p', apiKey: 'k' });
    expect(key).toHaveLength(16);
    expect(targetCheckpointKey({ apiUrl: 'https://a', projectId: 'p', apiKey: 'k' })).toBe(key);
    expect(targetCheckpointKey({ apiUrl: 'https://b', projectId: 'p', apiKey: 'k' })).not.toBe(key);
  });
});

describe('SessionCheckpointStore trace position', () => {
  it('records acknowledged span ids and shares the file with guard positions', () => {
    const file = tempFile();
    const store = createSessionCheckpointStore({ filePath: file });
    store.recordGuardDelivered('c', { cursor: 'g1', ids: ['e1'] });
    store.recordTraceAcked('c', { spanIds: ['s1', 's2'], rootHash: 'root-1' });
    store.recordTraceAcked('c', { spanIds: ['s2', 's3'] });

    const reloaded = createSessionCheckpointStore({ filePath: file });
    expect(reloaded.loadTrace('c')?.ackedSpanIds).toEqual(['s1', 's2', 's3']);
    expect(reloaded.loadTrace('c')?.rootHash).toBe('root-1');
    // Guard position survives independently.
    expect(reloaded.loadGuard('c')?.cursor).toBe('g1');

    const raw = JSON.parse(readFileSync(file, 'utf8')) as {
      version: number;
      conversations: Record<string, { guard?: unknown; trace?: unknown }>;
    };
    expect(raw.version).toBe(3);
    expect(raw.conversations['c']?.guard).toBeDefined();
    expect(raw.conversations['c']?.trace).toBeDefined();
  });

  it('replaces the root hash when a new root is acknowledged', () => {
    const file = tempFile();
    const store = createSessionCheckpointStore({ filePath: file });
    store.recordTraceAcked('c', { spanIds: ['s1'], rootHash: 'root-1' });
    store.recordTraceAcked('c', { spanIds: ['s2'], rootHash: 'root-2' });
    expect(store.loadTrace('c')?.rootHash).toBe('root-2');
  });

  it('uses a larger retention limit for trace ACK ids than guard ids', () => {
    const file = tempFile();
    const store = createSessionCheckpointStore({ filePath: file });
    store.recordGuardDelivered('g', { ids: Array.from({ length: 1_200 }, (_, i) => `g${i}`) });
    store.recordTraceAcked('t', { spanIds: Array.from({ length: 25_000 }, (_, i) => `t${i}`) });

    const guardIds = store.loadGuard('g')?.sentIds ?? [];
    const traceIds = store.loadTrace('t')?.ackedSpanIds ?? [];
    expect(guardIds).toHaveLength(1_000);
    expect(guardIds[0]).toBe('g200');
    expect(traceIds).toHaveLength(20_000);
    expect(traceIds[0]).toBe('t5000');
  });

  it('does not read checkpoint state from the retired v2 format', () => {
    const file = tempFile();
    writeFileSync(
      file,
      JSON.stringify({
        version: 2,
        conversations: { c: { trace: { ackedSpanIds: ['old'], updatedAtMs: 1 } } },
      }),
    );
    const store = createSessionCheckpointStore({ filePath: file });
    expect(store.loadTrace('c')).toBeNull();
  });
});
