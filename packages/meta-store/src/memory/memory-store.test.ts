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

const orgId = 'org-1';
const otherOrgId = 'org-2';
const projectId = 'project-1';
const otherProjectId = 'project-2';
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
     VALUES ('org-1', 'org-1', 'Org', 1, 1), ('org-2', 'org-2', 'Org 2', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Project', 1, 1),
            ('project-2', 'org-1', 'project-2', 'Project 2', 1, 1);`,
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
    orgId,
    projectId,
    visibility: 'project',
    status: 'active',
    pinned: false,
    content,
    topics: ['ci'],
    fingerprint: memoryFingerprint(content),
    citations: [{ conversationId: 'c1', excerpt: content.slice(0, 12) }],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('DrizzleMemoryStore natural key', () => {
  it('enforces one row per project-scope fingerprint and finds it by fingerprint', async () => {
    const first = record();
    await store.insertMemory(first);
    const second = record({ id: 'mmem_other' });
    await expect(store.insertMemory(second)).rejects.toThrow();

    const found = await store.findByFingerprint(orgId, first.fingerprint, {
      visibility: 'project',
      projectId,
    });
    expect(found?.id).toBe(first.id);
  });

  it('isolates fingerprints across organizations and visibility scopes', async () => {
    const first = record();
    await store.insertMemory(first);

    // Same fingerprint under another project in the same organization is a separate row.
    const otherProject = record({ id: 'mmem_other_project', projectId: otherProjectId });
    await store.insertMemory(otherProject);
    expect(
      (
        await store.findByFingerprint(orgId, first.fingerprint, {
          visibility: 'project',
          projectId: otherProjectId,
        })
      )?.id,
    ).toBe(otherProject.id);

    // Same fingerprint in another organization is a separate row.
    const otherOrg = record({
      id: 'mmem_other_org',
      orgId: otherOrgId,
      projectId: null,
      visibility: 'org',
    });
    await store.insertMemory(otherOrg);

    // Organization-visibility memories dedupe across every project in the organization.
    const orgWide = record({ id: 'mmem_org_wide', visibility: 'org', projectId: null });
    await store.insertMemory(orgWide);
    await expect(
      store.insertMemory(
        record({ id: 'mmem_org_wide_dup', visibility: 'org', projectId: otherProjectId }),
      ),
    ).rejects.toThrow();
    expect(await store.findByFingerprint(orgId, first.fingerprint, { visibility: 'org' })).toEqual(
      expect.objectContaining({ id: orgWide.id }),
    );

    // Project-scoped rows with the same fingerprint coexist with the org-wide row.
    expect(
      (
        await store.findByFingerprint(orgId, first.fingerprint, {
          visibility: 'project',
          projectId: otherProjectId,
        })
      )?.id,
    ).toBe(otherProject.id);
  });

  it('recomputes fingerprint on update and persists it', async () => {
    const row = record();
    await store.insertMemory(row);
    const next = 'Prefer the node server for local development.';
    await store.updateMemory(orgId, row.id, {
      content: next,
      fingerprint: memoryFingerprint(next),
      updatedAt: 3,
    });
    const updated = await store.getMemory(orgId, row.id);
    expect(updated?.content).toBe(next);
    expect(updated?.fingerprint).toBe(memoryFingerprint(next));
  });
});

describe('DrizzleMemoryStore listing', () => {
  it('returns rows newest-updated first', async () => {
    await store.insertMemory(
      record({ id: 'mmem_first', content: 'Convention one long enough.', updatedAt: 2 }),
    );
    await store.insertMemory(
      record({
        id: 'mmem_second',
        content: 'Prefer concise replies.',
        updatedAt: 1,
      }),
    );

    const all = await store.listMemories(orgId, { limit: 50 });
    expect(all.map((m) => m.id)).toEqual(['mmem_first', 'mmem_second']);
  });

  it('lists organization memories together with the consuming project rows', async () => {
    await store.insertMemory(
      record({
        id: 'mmem_org',
        visibility: 'org',
        projectId: null,
        content: 'Shared org guidance.',
      }),
    );
    await store.insertMemory(record({ id: 'mmem_p1', content: 'Project one guidance.' }));
    await store.insertMemory(
      record({ id: 'mmem_p2', projectId: otherProjectId, content: 'Project two guidance.' }),
    );

    const consumed = await store.listMemories(orgId, { projectId, limit: 50 });
    expect(consumed.map((m) => m.id).sort()).toEqual(['mmem_org', 'mmem_p1']);

    const orgLibrary = await store.listMemories(orgId, { limit: 50 });
    expect(orgLibrary.map((m) => m.id).sort()).toEqual(['mmem_org', 'mmem_p1', 'mmem_p2']);
  });

  it('isolates memories across organizations', async () => {
    await store.insertMemory(record({ id: 'mmem_org_1' }));
    await store.insertMemory(
      record({
        id: 'mmem_org_2',
        orgId: otherOrgId,
        projectId: null,
        visibility: 'org',
      }),
    );

    expect((await store.listMemories(orgId)).map((m) => m.id)).toEqual(['mmem_org_1']);
    expect((await store.listMemories(otherOrgId)).map((m) => m.id)).toEqual(['mmem_org_2']);
    expect(await store.getMemory(otherOrgId, 'mmem_org_1')).toBeNull();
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

    const recent = await store.listMemories(orgId, { limit: 10 });
    expect(recent.map((m) => m.id)).toEqual(['mmem_newer', 'mmem_old_pinned']);
    expect(recent.find((m) => m.id === 'mmem_old_pinned')?.pinned).toBe(true);

    const pinnedFirst = await store.listMemories(orgId, { limit: 10, pinnedFirst: true });
    expect(pinnedFirst.map((m) => m.id)).toEqual(['mmem_old_pinned', 'mmem_newer']);

    const updated = await store.updateMemory(orgId, 'mmem_newer', {
      pinned: true,
      updatedAt: 6,
    });
    expect(updated?.pinned).toBe(true);
  });

  it('escapes LIKE wildcards in the query', async () => {
    await store.insertMemory(record({ id: 'mmem_plain', content: 'Use 100% coverage gates.' }));
    // '%' is a literal term: only the row containing "100%" matches.
    const matches = await store.listMemories(orgId, { query: '100%' });
    expect(matches.map((m) => m.id)).toEqual(['mmem_plain']);

    const underscore = await store.listMemories(orgId, { query: 'a_b' });
    expect(underscore).toHaveLength(0);
  });

  it('defaults to active rows and can include archived rows', async () => {
    await store.insertMemory(
      record({ id: 'mmem_active', content: 'Active convention statement.' }),
    );
    await store.insertMemory(
      record({ id: 'mmem_archived', status: 'archived', content: 'Outdated port statement.' }),
    );

    const active = await store.listMemories(orgId, { limit: 50 });
    expect(active.map((m) => m.id)).toEqual(['mmem_active']);

    const archived = await store.listMemories(orgId, { status: 'archived' });
    expect(archived.map((m) => m.id)).toEqual(['mmem_archived']);
    const all = await store.listMemories(orgId, { status: 'all' });
    expect(all.map((m) => m.id).sort()).toEqual(['mmem_active', 'mmem_archived']);
  });

  it('persists an archive and restore', async () => {
    const row = record();
    await store.insertMemory(row);

    await store.updateMemory(orgId, row.id, { status: 'archived', updatedAt: 3 });
    expect((await store.getMemory(orgId, row.id))?.status).toBe('archived');
    expect(await store.listMemories(orgId, { limit: 10 })).toHaveLength(0);

    await store.updateMemory(orgId, row.id, { status: 'active', updatedAt: 4 });
    expect((await store.getMemory(orgId, row.id))?.status).toBe('active');
    expect(await store.listMemories(orgId, { limit: 10 })).toHaveLength(1);
  });
});

describe('DrizzleMemoryStore deletion', () => {
  it('hard-deletes a row and reports whether it existed', async () => {
    const row = record();
    await store.insertMemory(row);

    expect(await store.deleteMemory(orgId, row.id)).toBe(true);
    expect(await store.getMemory(orgId, row.id)).toBeNull();
    expect(await store.deleteMemory(orgId, row.id)).toBe(false);
  });
});
