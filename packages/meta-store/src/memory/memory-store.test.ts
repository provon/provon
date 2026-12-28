import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryFingerprint, type MemoryRecord } from '@provon/memory';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleMemoryStore } from './memory-store.js';

const projectId = 'project-1';
const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

let client: Client;
let dbPath: string;
let store: DrizzleMemoryStore;

beforeEach(async () => {
  dbPath = join(tmpdir(), `provon-memory-store-${randomUUID()}.db`);
  client = createClient({ url: `file:${dbPath}` });
  await migrate(createMetaDb(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.executeMultiple(
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org-1', 'org-1', 'Org', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Project', 1, 1);`,
  );
  store = new DrizzleMemoryStore(createMetaDb(client) as never);
});

afterEach(() => {
  client.close();
  rmSync(dbPath, { force: true });
});

function record(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  const content = overrides.content ?? 'Always run pnpm test before committing.';
  return {
    id: `mmem_${randomUUID()}`,
    projectId,
    kind: 'project_convention',
    status: 'active',
    content,
    topics: ['ci'],
    fingerprint: memoryFingerprint('project_convention', content),
    citations: [{ conversationId: 'c1', excerpt: content.slice(0, 12) }],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('DrizzleMemoryStore natural key', () => {
  it('enforces one row per project+fingerprint and finds it by fingerprint', async () => {
    const first = record();
    await store.insertMemory(first);
    const second = record({ id: 'mmem_other' });
    await expect(store.insertMemory(second)).rejects.toThrow();

    const found = await store.findByFingerprint(projectId, first.fingerprint);
    expect(found?.id).toBe(first.id);
  });

  it('recomputes fingerprint and kind on update and persists them', async () => {
    const row = record();
    await store.insertMemory(row);
    const next = 'Prefer the node server for local development.';
    await store.updateMemory(projectId, row.id, {
      kind: 'workflow',
      content: next,
      fingerprint: memoryFingerprint('workflow', next),
      updatedAt: 3,
    });
    const updated = await store.getMemory(projectId, row.id);
    expect(updated?.kind).toBe('workflow');
    expect(updated?.fingerprint).toBe(memoryFingerprint('workflow', next));
  });
});

describe('DrizzleMemoryStore listing', () => {
  it('returns rows newest-updated first and applies the kind filter', async () => {
    await store.insertMemory(
      record({ id: 'mmem_conv', content: 'Convention one long enough.', updatedAt: 2 }),
    );
    await store.insertMemory(
      record({
        id: 'mmem_kind',
        kind: 'user_preference',
        content: 'Prefer concise replies.',
        updatedAt: 1,
      }),
    );

    const all = await store.listMemories(projectId, { limit: 50 });
    expect(all.map((m) => m.id)).toEqual(['mmem_conv', 'mmem_kind']);

    const prefs = await store.listMemories(projectId, { kind: 'user_preference' });
    expect(prefs.map((m) => m.id)).toEqual(['mmem_kind']);
  });

  it('persists pinned and orders pinned rows first only when requested', async () => {
    await store.insertMemory(
      record({
        id: 'mmem_old_pinned',
        content: 'Pinned old convention.',
        updatedAt: 1,
        pinned: true,
      }),
    );
    await store.insertMemory(
      record({ id: 'mmem_newer', content: 'Newer convention statement.', updatedAt: 5 }),
    );

    const recent = await store.listMemories(projectId, { limit: 10 });
    expect(recent.map((m) => m.id)).toEqual(['mmem_newer', 'mmem_old_pinned']);
    expect(recent.find((m) => m.id === 'mmem_old_pinned')?.pinned).toBe(true);

    const pinnedFirst = await store.listMemories(projectId, { limit: 10, pinnedFirst: true });
    expect(pinnedFirst.map((m) => m.id)).toEqual(['mmem_old_pinned', 'mmem_newer']);

    const updated = await store.updateMemory(projectId, 'mmem_newer', {
      pinned: true,
      updatedAt: 6,
    });
    expect(updated?.pinned).toBe(true);
  });

  it('escapes LIKE wildcards in the query', async () => {
    await store.insertMemory(record({ id: 'mmem_plain', content: 'Use 100% coverage gates.' }));
    // '%' is a literal term: only the row containing "100%" matches.
    const matches = await store.listMemories(projectId, { query: '100%' });
    expect(matches.map((m) => m.id)).toEqual(['mmem_plain']);

    const underscore = await store.listMemories(projectId, { query: 'a_b' });
    expect(underscore).toHaveLength(0);
  });

  it('defaults to active rows and can include archived rows', async () => {
    await store.insertMemory(
      record({ id: 'mmem_active', content: 'Active convention statement.' }),
    );
    await store.insertMemory(
      record({ id: 'mmem_archived', status: 'archived', content: 'Outdated port statement.' }),
    );

    const active = await store.listMemories(projectId, { limit: 50 });
    expect(active.map((m) => m.id)).toEqual(['mmem_active']);

    const archived = await store.listMemories(projectId, { status: 'archived' });
    expect(archived.map((m) => m.id)).toEqual(['mmem_archived']);
    const all = await store.listMemories(projectId, { status: 'all' });
    expect(all.map((m) => m.id).sort()).toEqual(['mmem_active', 'mmem_archived']);
  });

  it('persists an archive and restore', async () => {
    const row = record();
    await store.insertMemory(row);

    await store.updateMemory(projectId, row.id, { status: 'archived', updatedAt: 3 });
    expect((await store.getMemory(projectId, row.id))?.status).toBe('archived');
    expect(await store.listMemories(projectId, { limit: 10 })).toHaveLength(0);

    await store.updateMemory(projectId, row.id, { status: 'active', updatedAt: 4 });
    expect((await store.getMemory(projectId, row.id))?.status).toBe('active');
    expect(await store.listMemories(projectId, { limit: 10 })).toHaveLength(1);
  });
});

describe('DrizzleMemoryStore deletion', () => {
  it('hard-deletes a row and reports whether it existed', async () => {
    const row = record();
    await store.insertMemory(row);

    expect(await store.deleteMemory(projectId, row.id)).toBe(true);
    expect(await store.getMemory(projectId, row.id)).toBeNull();
    expect(await store.deleteMemory(projectId, row.id)).toBe(false);
  });
});
