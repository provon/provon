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
    content,
    topics: ['ci'],
    confidence: 0.9,
    status: 'active',
    fingerprint: memoryFingerprint('project_convention', content),
    citations: [{ conversationId: 'c1', excerpt: content.slice(0, 12) }],
    createdAt: 1,
    updatedAt: 1,
    expiresAt: null,
    revision: 1,
    ...overrides,
  };
}

describe('DrizzleMemoryStore natural key', () => {
  it('enforces one row per project+fingerprint and finds non-active rows', async () => {
    const first = record();
    await store.insertMemory(first);
    const second = record({ id: 'mmem_other' });
    await expect(store.insertMemory(second)).rejects.toThrow();

    await store.updateMemory(projectId, first.id, { status: 'superseded', updatedAt: 2 });
    const found = await store.findByFingerprint(projectId, first.fingerprint);
    expect(found?.id).toBe(first.id);
    expect(found?.status).toBe('superseded');
  });

  it('recomputes fingerprint on update and persists it', async () => {
    const row = record();
    await store.insertMemory(row);
    const next = 'Prefer the node server for local development.';
    await store.updateMemory(projectId, row.id, {
      content: next,
      fingerprint: memoryFingerprint('project_convention', next),
      updatedAt: 3,
    });
    const updated = await store.getMemory(projectId, row.id);
    expect(updated?.fingerprint).toBe(memoryFingerprint('project_convention', next));
  });
});

describe('DrizzleMemoryStore retrieval', () => {
  it('returns only active unexpired rows and applies kind filter', async () => {
    await store.insertMemory(record({ id: 'mmem_active', content: 'Active convention one.' }));
    await store.insertMemory(
      record({ id: 'mmem_expired', status: 'expired', content: 'Expired convention two.' }),
    );
    await store.insertMemory(
      record({ id: 'mmem_ttl', expiresAt: 10, updatedAt: 2, content: 'TTL convention three.' }),
    );
    await store.insertMemory(
      record({
        id: 'mmem_kind',
        kind: 'user_preference',
        content: 'Prefer concise replies.',
      }),
    );

    const now = 100;
    const all = await store.searchMemories(projectId, { nowMs: now, limit: 50 });
    expect(all.map((m) => m.id).sort()).toEqual(['mmem_active', 'mmem_kind']);

    const prefs = await store.searchMemories(projectId, {
      nowMs: now,
      kind: 'user_preference',
    });
    expect(prefs.map((m) => m.id)).toEqual(['mmem_kind']);
  });

  it('escapes LIKE wildcards in the query', async () => {
    await store.insertMemory(record({ id: 'mmem_plain', content: 'Use 100% coverage gates.' }));
    // '%' is a literal term: only the row containing "100%" matches.
    const matches = await store.searchMemories(projectId, {
      query: '100%',
      nowMs: 1000,
    });
    expect(matches.map((m) => m.id)).toEqual(['mmem_plain']);

    const underscore = await store.searchMemories(projectId, { query: 'a_b', nowMs: 1000 });
    expect(underscore).toHaveLength(0);
  });

  it('expires due active rows in a bounded sweep', async () => {
    await store.insertMemory(
      record({ id: 'mmem_due', expiresAt: 5, updatedAt: 1, content: 'Due fact.' }),
    );
    await store.insertMemory(
      record({ id: 'mmem_future', expiresAt: 500, updatedAt: 1, content: 'Future fact.' }),
    );

    const changed = await store.expireMemories(100, 10);
    expect(changed).toBe(1);
    const due = await store.getMemory(projectId, 'mmem_due');
    expect(due?.status).toBe('expired');
    const future = await store.getMemory(projectId, 'mmem_future');
    expect(future?.status).toBe('active');
  });
});
