import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MemoryDocumentEntry, MemoryRecord } from '@provon/memory';
import { MemoryFileStore } from './memory-file.js';
import { JsonMemorySyncStateStore, emptyMemorySyncState } from './memory-sync-state.js';
import {
  MemorySyncEngine,
  type MemoryFileSyncPort,
  type MemoryRemotePort,
} from './memory-sync-engine.js';
import { memoryFingerprint } from '@provon/memory';

const dirs: string[] = [];
async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'provon-sync-engine-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function remoteMemory(id: string, content: string): MemoryRecord {
  return {
    id,
    projectId: 'p1',
    ruleId: 'r',
    kind: 'workflow',
    status: 'active',
    content,
    topics: [],
    confidence: 0.9,
    fingerprint: memoryFingerprint('workflow', content),
    citations: [],
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
  };
}

function fakeRemote(records: MemoryRecord[], pushImpl?: MemoryRemotePort['syncMemories']) {
  const pushed: unknown[] = [];
  const port: MemoryRemotePort = {
    listMemories: vi.fn(async () => records),
    syncMemories: vi.fn(async (entries) => {
      pushed.push(...entries);
      if (pushImpl) return pushImpl(entries);
      return { upserted: entries.length };
    }),
  };
  return { port, pushed };
}

async function engineFor(dir: string, remote: MemoryRemotePort) {
  const file = new MemoryFileStore(join(dir, 'MEMORY.md'));
  const state = new JsonMemorySyncStateStore(join(dir, 'state.json'));
  const engine = new MemorySyncEngine({ file, remote, state });
  return { file, state, engine };
}

describe('MemorySyncEngine', () => {
  it('pulls remote-only rows into MEMORY.md and pushes file-only rows', async () => {
    const dir = await workspace();
    const { file, engine } = await engineFor(
      dir,
      fakeRemote([remoteMemory('m1', 'Remote release runbook step.')]).port,
    );

    await file.remember({
      kind: 'project_convention',
      content: 'Local convention to run typecheck first.',
    });

    const outcome = await engine.reconcile();
    expect(outcome.synced).toBe(true);
    expect(outcome.pulled).toBe(1);
    expect(outcome.pushed).toBe(1);

    const entries = await file.listEntries();
    const contents = entries.map((e) => e.content);
    expect(contents).toContain('Remote release runbook step.');
    expect(contents).toContain('Local convention to run typecheck first.');
    const pulled = entries.find((e) => e.content === 'Remote release runbook step.');
    expect(pulled?.source).toBe('provon:m1');
  });

  it('is idempotent on a second sync (no duplicate pull/push)', async () => {
    const dir = await workspace();
    const remote = fakeRemote([remoteMemory('m1', 'Remote release runbook step.')]);
    const { engine } = await engineFor(dir, remote.port);
    await engine.reconcile();
    const second = await engine.reconcile();
    expect(second.pulled).toBe(0);
    expect(second.pushed).toBe(0);
    expect(remote.port.listMemories).toHaveBeenCalledTimes(2);
  });

  it('tombstones a removed line so the remote row is not pulled back', async () => {
    const dir = await workspace();
    const remote = fakeRemote([remoteMemory('m1', 'Remote fact that may be deleted locally.')]);
    const { file, engine, state } = await engineFor(dir, remote.port);

    await engine.reconcile();
    expect(await file.listEntries()).toHaveLength(1);

    // User removes the pulled bullet by rewriting the document without it.
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(dir, 'MEMORY.md'), '# Project Memory\n\n## Workflow\n', 'utf8');

    const outcome = await engine.reconcile();
    expect(outcome.pulled).toBe(0);
    const saved = await state.load();
    expect(saved.tombstones.length).toBeGreaterThan(0);
    expect(await file.listEntries()).toHaveLength(0);
  });

  it('degrades to pull-only when push is forbidden (403)', async () => {
    const dir = await workspace();
    const remote = fakeRemote([], async () => {
      const error = new Error('forbidden') as Error & { status: number };
      error.status = 403;
      throw error;
    });
    const { file, engine } = await engineFor(dir, remote.port);
    await file.remember({ kind: 'workflow', content: 'A local-only workflow statement here.' });

    const outcome = await engine.reconcile();
    expect(outcome.pushed).toBe(0);
    expect(outcome.pushForbidden).toBe(true);
    expect(outcome.remoteReachable).toBe(true);
  });

  it('skips mutation when the remote is unreachable', async () => {
    const dir = await workspace();
    const remote: MemoryRemotePort = {
      listMemories: vi.fn(async () => {
        throw new Error('network down');
      }),
      syncMemories: vi.fn(async () => ({ upserted: 0 })),
    };
    const { engine, state } = await engineFor(dir, remote);
    const outcome = await engine.reconcile();
    expect(outcome.synced).toBe(false);
    expect(outcome.remoteReachable).toBe(false);
    expect(await state.load()).toMatchObject({ lastSyncAt: null });
  });

  it('serializes concurrent reconciliations (no overlapping remote reads)', async () => {
    const dir = await workspace();
    let active = 0;
    let maxActive = 0;
    const remote: MemoryRemotePort = {
      listMemories: vi.fn(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 20));
        active -= 1;
        return [];
      }),
      syncMemories: vi.fn(async () => ({ upserted: 0 })),
    };
    const { engine } = await engineFor(dir, remote);
    const [a, b] = await Promise.all([engine.reconcile(), engine.reconcile()]);
    expect(a.synced).toBe(true);
    expect(b.synced).toBe(true);
    expect(maxActive).toBe(1);
    expect(remote.listMemories).toHaveBeenCalledTimes(2);
  });

  function documentEntry(
    over: Partial<MemoryDocumentEntry> & { fingerprint: string; content: string },
  ): MemoryDocumentEntry {
    return {
      id: `mmem${over.fingerprint}`,
      kind: 'workflow',
      topics: [],
      confidence: null,
      updatedAt: null,
      source: null,
      ...over,
    } as MemoryDocumentEntry;
  }

  it('aborts before tombstoning when the file cannot be read', async () => {
    const dir = await workspace();
    const state = new JsonMemorySyncStateStore(join(dir, 'state.json'));
    await state.save({ ...emptyMemorySyncState(), lastFileFingerprints: ['fp-known'] });

    const readError = Object.assign(new Error('EACCES'), { code: 'EACCES' });
    const file: MemoryFileSyncPort = {
      listEntries: vi.fn(async () => {
        throw readError;
      }),
      remember: vi.fn(async () => undefined),
    };
    const remote = fakeRemote([]);
    const engine = new MemorySyncEngine({ file, remote: remote.port, state });

    await expect(engine.reconcile()).rejects.toThrow('EACCES');
    const saved = await state.load();
    expect(saved.tombstones).toEqual([]);
    expect(saved.lastFileFingerprints).toEqual(['fp-known']);
    expect(saved.lastSyncAt).toBeNull();
  });

  it('skips invalid hand-written entries but pushes valid ones', async () => {
    const dir = await workspace();
    const state = new JsonMemorySyncStateStore(join(dir, 'state.json'));
    const entries = [
      documentEntry({ fingerprint: 'fp-valid', content: 'A valid workflow statement here.' }),
      documentEntry({ fingerprint: 'fp-short', content: 'short' }),
    ];
    const file: MemoryFileSyncPort = {
      listEntries: vi.fn(async () => entries),
      remember: vi.fn(async () => undefined),
    };
    const remote = fakeRemote([]);
    const engine = new MemorySyncEngine({ file, remote: remote.port, state });

    const outcome = await engine.reconcile();
    expect(outcome.skippedInvalid).toBe(1);
    expect(outcome.pushed).toBe(1);
    const wire = remote.pushed as unknown as Array<{ content: string }>;
    expect(wire).toHaveLength(1);
    expect(wire[0]!.content).toBe('A valid workflow statement here.');
  });

  it('chunks pushes into batches of at most 200', async () => {
    const dir = await workspace();
    const state = new JsonMemorySyncStateStore(join(dir, 'state.json'));
    const entries = Array.from({ length: 250 }, (_, i) =>
      documentEntry({
        fingerprint: `fp-${i}`,
        content: `Valid workflow statement number ${i} with padding.`,
      }),
    );
    const file: MemoryFileSyncPort = {
      listEntries: vi.fn(async () => entries),
      remember: vi.fn(async () => undefined),
    };
    const batches: number[] = [];
    const remote: MemoryRemotePort = {
      listMemories: vi.fn(async () => []),
      syncMemories: vi.fn(async (wire) => {
        batches.push(wire.length);
        return { upserted: wire.length };
      }),
    };
    const engine = new MemorySyncEngine({ file, remote, state });
    const outcome = await engine.reconcile();

    expect(batches).toEqual([200, 50]);
    expect(outcome.pushed).toBe(250);
  });

  it('surfaces server tombstoned fingerprints without removing local entries', async () => {
    const dir = await workspace();
    const state = new JsonMemorySyncStateStore(join(dir, 'state.json'));
    const entries = [
      documentEntry({ fingerprint: 'fp-deleted', content: 'A statement the server tombstoned.' }),
    ];
    const file: MemoryFileSyncPort = {
      listEntries: vi.fn(async () => entries),
      remember: vi.fn(async () => undefined),
    };
    const syncMemories = vi.fn(async () => ({
      upserted: 0,
      tombstonedFingerprints: ['fp-deleted'],
    }));
    const remote: MemoryRemotePort = {
      listMemories: vi.fn(async () => []),
      syncMemories,
    };
    const engine = new MemorySyncEngine({ file, remote, state });

    const outcome = await engine.reconcile();
    expect(outcome.tombstoned).toEqual(['fp-deleted']);
    // The engine does not rewrite the peer/local file on its own.
    expect(file.remember).not.toHaveBeenCalled();

    // The confirmed global tombstone is cached for this long-lived engine: a
    // second reconcile does not push the same rejected fingerprint again, but
    // still reports it so an explicit `remember` can roll the bullet back.
    const second = await engine.reconcile();
    expect(syncMemories).toHaveBeenCalledTimes(1);
    expect(second.tombstoned).toEqual(['fp-deleted']);
  });

  it('relearns a global tombstone with a fresh engine (process restart)', async () => {
    const dir = await workspace();
    const state = new JsonMemorySyncStateStore(join(dir, 'state.json'));
    const entries = [
      documentEntry({ fingerprint: 'fp-deleted', content: 'A statement the server tombstoned.' }),
    ];
    const makeFile = (): MemoryFileSyncPort => ({
      listEntries: vi.fn(async () => entries),
      remember: vi.fn(async () => undefined),
    });
    const makeRemote = (): MemoryRemotePort => ({
      listMemories: vi.fn(async () => []),
      syncMemories: vi.fn(async () => ({
        upserted: 0,
        tombstonedFingerprints: ['fp-deleted'],
      })),
    });

    await new MemorySyncEngine({ file: makeFile(), remote: makeRemote(), state }).reconcile();

    // A new engine has no in-memory cache: it tries once more and relearns.
    const remote2 = makeRemote();
    const outcome = await new MemorySyncEngine({
      file: makeFile(),
      remote: remote2,
      state,
    }).reconcile();
    expect(remote2.syncMemories).toHaveBeenCalledTimes(1);
    expect(outcome.tombstoned).toEqual(['fp-deleted']);
    // No client-side persisted global-tombstone list is introduced.
    const saved = await state.load();
    expect(saved).not.toHaveProperty('globalTombstones');
  });

  it('distinguishes 401 (invalid key) from 403 (missing write scope) and signals auth', async () => {
    const dir = await workspace();
    const state = new JsonMemorySyncStateStore(join(dir, 'state.json'));
    const onUnauthorized = vi.fn();

    const list401: MemoryRemotePort = {
      listMemories: vi.fn(async () => {
        throw Object.assign(new Error('unauthorized'), { status: 401 });
      }),
      syncMemories: vi.fn(async () => ({ upserted: 0 })),
    };
    const engine401 = new MemorySyncEngine({
      file: { listEntries: async () => [], remember: async () => undefined },
      remote: list401,
      state,
      onUnauthorized,
    });
    const out401 = await engine401.reconcile();
    expect(out401.unauthorized).toBe(true);
    expect(out401.pushForbidden).toBe(false);
    expect(onUnauthorized).toHaveBeenCalledOnce();

    const entries = [
      documentEntry({ fingerprint: 'fp-1', content: 'A valid workflow statement here.' }),
    ];
    const file: MemoryFileSyncPort = {
      listEntries: async () => entries,
      remember: async () => undefined,
    };
    const push401: MemoryRemotePort = {
      listMemories: vi.fn(async () => []),
      syncMemories: vi.fn(async () => {
        throw Object.assign(new Error('bad key'), { status: 401 });
      }),
    };
    const enginePush401 = new MemorySyncEngine({ file, remote: push401, state, onUnauthorized });
    const outPush = await enginePush401.reconcile();
    expect(outPush.unauthorized).toBe(true);
    expect(outPush.pushForbidden).toBe(false);
    expect(onUnauthorized).toHaveBeenCalledTimes(2);
  });

  it('P0 regression: a Workbench edit replaces the stale file block in place and never pushes old wording', async () => {
    const dir = await workspace();
    const contentA = 'Always run pnpm typecheck before opening a pull request.';
    const contentB = 'Always run typecheck and targeted tests before opening a pull request.';
    const record = remoteMemory('m1', contentA);
    const remote = fakeRemote([record]);
    const { file, engine } = await engineFor(dir, remote.port);

    await engine.reconcile();
    expect(await file.listEntries()).toHaveLength(1);

    // Simulate the same row being edited in the Workbench (id stable, fp moves).
    record.content = contentB;
    record.fingerprint = memoryFingerprint('workflow', contentB);
    record.updatedAt = 200;

    const outcome = await engine.reconcile();
    expect(outcome.pushed).toBe(0);
    const entries = await file.listEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.content).toBe(contentB);
    expect(entries[0]!.source).toBe('provon:m1');
    expect(remote.pushed).toHaveLength(0);
  });

  it('P1 regression: a manual file edit is pushed as an update by anchored id', async () => {
    const { readFile, writeFile } = await import('node:fs/promises');
    const dir = await workspace();
    const contentA = 'Use pnpm as the package manager for this repository.';
    const contentN = 'Use pnpm 10 with the frozen lockfile for this repository.';
    const record = remoteMemory('m1', contentA);
    const remote = fakeRemote([record]);
    const { file, engine } = await engineFor(dir, remote.port);

    await engine.reconcile();
    const path = join(dir, 'MEMORY.md');
    const text = await readFile(path, 'utf8');
    await writeFile(path, text.replace(contentA, contentN), 'utf8');

    const outcome = await engine.reconcile();
    expect(outcome.pushed).toBe(1);
    expect(remote.pushed).toHaveLength(1);
    expect(remote.pushed[0]).toMatchObject({ id: 'm1', content: contentN });
    expect(await file.listEntries()).toHaveLength(1);
  });
});
