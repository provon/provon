import { randomUUID } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { afterEach, describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { updateOrganizationSettings } from './organization-settings.js';
import { updateProjectSettings } from './project-settings.js';

const migrationDirectory = new URL('../../drizzle/', import.meta.url);
const databasePaths: string[] = [];

afterEach(async () => {
  await Promise.all(databasePaths.splice(0).map((path) => rm(path, { force: true })));
});

describe('workspace URL ids', () => {
  it('updates organization and project URL ids', async () => {
    const client = await createWorkspaceClient();

    await expect(
      updateOrganizationSettings(client as unknown as SqlExecutor, {
        organizationId: 'org1',
        slug: 'new-organization',
      }),
    ).resolves.toMatchObject({ id: 'org1', slug: 'new-organization' });
    await expect(
      updateProjectSettings(createMetaDb(client as unknown as SqlExecutor), {
        projectId: 'pro1',
        slug: 'new-project',
      }),
    ).resolves.toMatchObject({ id: 'pro1', slug: 'new-project' });
  });

  it('rejects project URL ids already used by another organization', async () => {
    const client = await createWorkspaceClient();

    await expect(
      updateProjectSettings(createMetaDb(client as unknown as SqlExecutor), {
        projectId: 'pro1',
        slug: 'project-two',
      }),
    ).rejects.toThrow('URL ID is already in use');
  });

  it('rejects duplicate organization URL ids', async () => {
    const client = await createWorkspaceClient();

    await expect(
      updateOrganizationSettings(client as unknown as SqlExecutor, {
        organizationId: 'org1',
        slug: 'org-two',
      }),
    ).rejects.toThrow('URL ID is already in use');
  });
});

async function createWorkspaceClient(): Promise<Client> {
  const path = join(tmpdir(), `provon-workspace-url-id-${randomUUID()}.db`);
  databasePaths.push(path);
  const client = createClient({ url: `file:${path}` });
  const files = (await readdir(migrationDirectory))
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, migrationDirectory), 'utf8');
    await client.executeMultiple(sql.replaceAll('--> statement-breakpoint', ''));
  }
  await client.batch([
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org1', 'org-one', 'Organization One', 1, 1),
            ('org2', 'org-two', 'Organization Two', 1, 1)`,
    `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('pro1', 'org1', 'project-one', 'Project One', 1, 1),
            ('pro2', 'org2', 'project-two', 'Project Two', 1, 1)`,
  ]);
  return client;
}
