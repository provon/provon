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
    ruleId: 'mmrl_1',
    kind: 'project_convention',
    status: 'active',
    content,
    topics: ['ci'],
    confidence: 0.9,
    fingerprint: memoryFingerprint('project_convention', content),
    citations: [{ conversationId: 'c1', excerpt: content.slice(0, 12) }],
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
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

describe('DrizzleMemoryStore retrieval', () => {
  it('returns stored rows and applies kind filter', async () => {
    await store.insertMemory(record({ id: 'mmem_conv', content: 'Convention one long enough.' }));
    await store.insertMemory(
      record({
        id: 'mmem_kind',
        kind: 'user_preference',
        content: 'Prefer concise replies.',
      }),
    );

    const all = await store.searchMemories(projectId, { limit: 50 });
    expect(all.map((m) => m.id).sort()).toEqual(['mmem_conv', 'mmem_kind']);

    const prefs = await store.searchMemories(projectId, {
      kind: 'user_preference',
    });
    expect(prefs.map((m) => m.id)).toEqual(['mmem_kind']);
  });

  it('escapes LIKE wildcards in the query', async () => {
    await store.insertMemory(record({ id: 'mmem_plain', content: 'Use 100% coverage gates.' }));
    // '%' is a literal term: only the row containing "100%" matches.
    const matches = await store.searchMemories(projectId, { query: '100%' });
    expect(matches.map((m) => m.id)).toEqual(['mmem_plain']);

    const underscore = await store.searchMemories(projectId, { query: 'a_b' });
    expect(underscore).toHaveLength(0);
  });

  it('defaults agent reads to active rows and can include invalidated rows', async () => {
    await store.insertMemory(
      record({ id: 'mmem_active', content: 'Active convention statement.' }),
    );
    await store.insertMemory(
      record({ id: 'mmem_invalid', status: 'invalid', content: 'Outdated port statement.' }),
    );

    // searchMemories is the agent retrieval surface: invalid rows are hidden.
    const searched = await store.searchMemories(projectId, { limit: 50 });
    expect(searched.map((m) => m.id)).toEqual(['mmem_active']);

    // listMemories defaults to active as well.
    const listed = await store.listMemories(projectId);
    expect(listed.map((m) => m.id)).toEqual(['mmem_active']);

    // The management surface can scope to invalid or all.
    const invalid = await store.listMemories(projectId, { status: 'invalid' });
    expect(invalid.map((m) => m.id)).toEqual(['mmem_invalid']);
    const all = await store.listMemories(projectId, { status: 'all' });
    expect(all.map((m) => m.id).sort()).toEqual(['mmem_active', 'mmem_invalid']);
  });

  it('persists a status change and reactivates a row', async () => {
    const row = record();
    await store.insertMemory(row);

    await store.updateMemory(projectId, row.id, { status: 'invalid', updatedAt: 3 });
    const invalid = await store.getMemory(projectId, row.id);
    expect(invalid?.status).toBe('invalid');
    expect(await store.searchMemories(projectId, { limit: 10 })).toHaveLength(0);

    await store.updateMemory(projectId, row.id, { status: 'active', updatedAt: 4 });
    const active = await store.getMemory(projectId, row.id);
    expect(active?.status).toBe('active');
    expect(await store.searchMemories(projectId, { limit: 10 })).toHaveLength(1);
  });
});

describe('DrizzleMemoryStore deletion tombstones', () => {
  it('records a tombstone when deleting and reports it for fingerprint filtering', async () => {
    const row = record();
    await store.insertMemory(row);

    expect(await store.deleteMemory(projectId, row.id)).toBe(true);
    expect(await store.getMemory(projectId, row.id)).toBeNull();
    expect(
      await store.findTombstonedFingerprints(projectId, [row.fingerprint, 'other-fp']),
    ).toEqual([row.fingerprint]);
    // Re-deleting an already gone row is a no-op and does not throw.
    expect(await store.deleteMemory(projectId, row.id)).toBe(false);
    expect(await store.findTombstonedFingerprints(projectId, [row.fingerprint])).toEqual([
      row.fingerprint,
    ]);
  });

  it('scopes tombstones by project', async () => {
    const row = record();
    await store.insertMemory(row);
    await store.deleteMemory(projectId, row.id);
    expect(await store.findTombstonedFingerprints('project-other', [row.fingerprint])).toEqual([]);
  });
});
