import { afterEach, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MemoryFileReadError,
  MemoryFileStore,
  resolveMemoryFilePath,
  withDocumentLock,
} from './memory-file.js';

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'provon-memfile-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('resolveMemoryFilePath', () => {
  it('joins the configured name onto cwd and accepts absolute paths', () => {
    expect(resolveMemoryFilePath('/ws', undefined)).toBe(join('/ws', 'MEMORY.md'));
    expect(resolveMemoryFilePath('/ws', 'notes/mem.md')).toBe(join('/ws', 'notes/mem.md'));
    expect(resolveMemoryFilePath('/ws', '/abs/MEMORY.md')).toBe('/abs/MEMORY.md');
  });

  it('returns undefined for a relative path without cwd', () => {
    expect(resolveMemoryFilePath(undefined, 'MEMORY.md')).toBeUndefined();
  });
});

describe('MemoryFileStore', () => {
  it('creates the canonical document and reads entries back', async () => {
    const dir = await tempDir();
    const file = join(dir, 'MEMORY.md');
    const store = new MemoryFileStore(file);

    const result = await store.remember({
      kind: 'project_convention',
      content: 'Always run pnpm test before committing.',
    });
    expect(result.duplicate).toBe(false);
    expect(result.entry?.kind).toBe('project_convention');

    const raw = await readFile(file, 'utf8');
    expect(raw).toContain('# Project Memory');
    expect(raw).toContain('## Project convention');

    const entries = await store.listEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.content).toBe('Always run pnpm test before committing.');
  });

  it('deduplicates identical statements and preserves other entries', async () => {
    const dir = await tempDir();
    const store = new MemoryFileStore(join(dir, 'MEMORY.md'));
    await store.remember({ kind: 'workflow', content: 'Release in dependency order.' });
    const second = await store.remember({
      kind: 'workflow',
      content: 'Release in dependency order.',
    });
    expect(second.duplicate).toBe(true);
    expect(await store.listEntries()).toHaveLength(1);

    await store.remember({ kind: 'environment_fact', content: 'The DB listens on port 5432.' });
    expect(await store.listEntries()).toHaveLength(2);
  });

  it('is safe under concurrent writes to the same file', async () => {
    const dir = await tempDir();
    const file = join(dir, 'MEMORY.md');
    const store = new MemoryFileStore(file);
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        store.remember({
          kind: 'workflow',
          content: `Distinct concurrent workflow step number ${i}.`,
        }),
      ),
    );
    const entries = await store.listEntries();
    expect(entries).toHaveLength(12);
  });

  it('returns an empty list when the file is missing', async () => {
    const store = new MemoryFileStore(join(await tempDir(), 'nope', 'MEMORY.md'));
    expect(await store.listEntries()).toEqual([]);
  });

  it('refuses content shorter than the domain minimum', async () => {
    const store = new MemoryFileStore(join(await tempDir(), 'MEMORY.md'));
    await expect(store.remember({ kind: 'workflow', content: 'short' })).rejects.toThrow(/8/);
  });

  it('never overwrites an unreadable document: read errors are not "empty"', async () => {
    const dir = await tempDir();
    const file = join(dir, 'MEMORY.md');
    const original =
      '# Project Memory\n\n## Workflow\n\n- Important statement that must survive any read failure.\n';
    await writeFile(file, original, 'utf8');
    await chmod(file, 0o000);

    const store = new MemoryFileStore(file);
    await expect(store.readText()).rejects.toBeInstanceOf(MemoryFileReadError);
    await expect(
      store.remember({ kind: 'workflow', content: 'A replacement statement that must not land.' }),
    ).rejects.toBeInstanceOf(MemoryFileReadError);

    await chmod(file, 0o644);
    const onDisk = await readFile(file, 'utf8');
    expect(onDisk).toBe(original);
  });

  it('removes an entry by fingerprint with forget()', async () => {
    const store = new MemoryFileStore(join(await tempDir(), 'MEMORY.md'));
    const first = await store.remember({
      kind: 'workflow',
      content: 'First workflow statement with padding.',
    });
    await store.remember({ kind: 'workflow', content: 'Second workflow statement with padding.' });

    const result = await store.forget(first.fingerprint);
    expect(result.removed).toBe(true);
    const entries = await store.listEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.content).toContain('Second');
    expect(await store.forget(first.fingerprint)).toMatchObject({ removed: false });
  });

  it('serializes lock holders and releases the lock afterwards', async () => {
    const dir = await tempDir();
    const file = join(dir, 'MEMORY.md');
    let active = 0;
    let maxActive = 0;
    const run = () =>
      withDocumentLock(
        file,
        async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 30));
          active -= 1;
        },
        { retryMs: 5, timeoutMs: 2_000, staleMs: 1_000 },
      );

    await Promise.all([run(), run(), run()]);
    expect(maxActive).toBe(1);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it('reclaims a stale lock whose owner process is dead', async () => {
    const dir = await tempDir();
    const file = join(dir, 'MEMORY.md');
    const lock = `${file}.lock`;
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    const deadPid = dead.pid ?? 999_999;
    await writeFile(lock, JSON.stringify({ pid: deadPid, token: 'old', at: 0 }), 'utf8');
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);

    let ran = false;
    await withDocumentLock(
      file,
      async () => {
        ran = true;
      },
      { retryMs: 5, timeoutMs: 2_000, staleMs: 1_000 },
    );
    expect(ran).toBe(true);
  });
});
