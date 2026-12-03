import { randomUUID } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectCapacityLimitError } from '@provon/tenancy/workspace-store';
import { createMetaDb, metaSchema } from '../db/meta-db.js';
import type { WorkspaceDb } from '../db/scopes.js';
import { deleteProject } from './project-settings.js';
import { DrizzleWorkspaceStore } from './workspace-store.js';

const migrationDirectory = new URL('../../drizzle/', import.meta.url);
const databasePaths: string[] = [];

afterEach(async () => {
  await Promise.all(databasePaths.splice(0).map((path) => rm(path, { force: true })));
});

describe('DrizzleWorkspaceStore neutral active-project cap', () => {
  it('admits unlimited creation when no neutral cap parameter is supplied', async () => {
    const { client, store, actorUserId } = await createHarness();
    const org = await store.createOrganization({ actorUserId, name: 'Org A' });

    await store.createProject({
      actorUserId,
      organizationId: org.id,
      name: 'Project One',
    });
    await expect(
      store.createProject({
        actorUserId,
        organizationId: org.id,
        name: 'Project Two',
      }),
    ).resolves.toBeTruthy();
    await expect(activeCount(client, org.id)).resolves.toBe(2);
    client.close();
  });

  it('uses the real active-row count in the conditional insert, ignoring any stale caller snapshot', async () => {
    const { client, store, actorUserId } = await createHarness();
    const org = await store.createOrganization({ actorUserId, name: 'Org B' });

    await store.createProject({
      actorUserId,
      organizationId: org.id,
      name: 'Current One',
      maxActiveProjects: 1,
    });

    // The route/policy preflight may pass a stale subject count of zero; the
    // store subquery counts committed active rows and therefore rejects anyway.
    await expect(
      store.createProject({
        actorUserId,
        organizationId: org.id,
        name: 'Stale snapshot second project',
        maxActiveProjects: 1,
      }),
    ).rejects.toBeInstanceOf(ProjectCapacityLimitError);

    await expect(activeCount(client, org.id)).resolves.toBe(1);
    client.close();
  });

  it('frees the cap immediately after a soft delete without a commercial delete hook', async () => {
    const { client, db, store, actorUserId } = await createHarness();
    const org = await store.createOrganization({ actorUserId, name: 'Org C' });
    const first = await store.createProject({
      actorUserId,
      organizationId: org.id,
      name: 'Current',
      maxActiveProjects: 1,
    });

    await expect(
      store.createProject({
        actorUserId,
        organizationId: org.id,
        name: 'Blocked before delete',
        maxActiveProjects: 1,
      }),
    ).rejects.toBeInstanceOf(ProjectCapacityLimitError);

    await deleteProject(db, { projectId: first.id });
    await expect(activeCount(client, org.id)).resolves.toBe(0);

    await expect(
      store.createProject({
        actorUserId,
        organizationId: org.id,
        name: 'Replacement after delete',
        maxActiveProjects: 1,
      }),
    ).resolves.toBeTruthy();
    await expect(activeCount(client, org.id)).resolves.toBe(1);
    client.close();
  });

  it('admits exactly one of two concurrent cap-1 inserts', async () => {
    const { client, store, actorUserId } = await createHarness();
    const org = await store.createOrganization({ actorUserId, name: 'Org D' });

    const outcomes = await Promise.allSettled([
      store.createProject({
        actorUserId,
        organizationId: org.id,
        name: 'Concurrent A',
        maxActiveProjects: 1,
      }),
      store.createProject({
        actorUserId,
        organizationId: org.id,
        name: 'Concurrent B',
        maxActiveProjects: 1,
      }),
    ]);

    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(
      outcomes.filter(
        (result) =>
          result.status === 'rejected' && result.reason instanceof ProjectCapacityLimitError,
      ),
    ).toHaveLength(1);
    await expect(activeCount(client, org.id)).resolves.toBe(1);
    client.close();
  });
});

async function createHarness(): Promise<{
  client: Client;
  db: WorkspaceDb;
  store: DrizzleWorkspaceStore;
  actorUserId: string;
}> {
  const client = createTestClient();
  await applyMigrations(client);
  const db = createMetaDb(client) as unknown as WorkspaceDb;
  const now = Date.now();
  const actorUserId = 'user_test';
  await db.insert(metaSchema.users).values({
    id: actorUserId,
    email: 'capacity-test@example.test',
    name: 'Capacity Test',
    emailVerified: now,
    sessionValidAfter: 0,
    image: null,
    createdAt: now,
    updatedAt: now,
  });
  return { client, db, store: new DrizzleWorkspaceStore(db), actorUserId };
}

function createTestClient(): Client {
  const path = join(tmpdir(), `provon-workspace-capacity-${randomUUID()}.db`);
  databasePaths.push(path);
  return createClient({ url: `file:${path}` });
}

async function applyMigrations(client: Client): Promise<void> {
  const files = (await readdir(migrationDirectory))
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, migrationDirectory), 'utf8');
    await client.executeMultiple(sql.replaceAll('--> statement-breakpoint', ''));
  }
}

async function activeCount(client: Client, organizationId: string): Promise<number> {
  const result = await client.execute({
    sql: 'SELECT COUNT(*) AS active_count FROM projects WHERE org_id = ? AND deleted_at IS NULL',
    args: [organizationId],
  });
  return Number(result.rows[0]?.active_count ?? 0);
}
