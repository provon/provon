import { createClient } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleProjectConnectorsStore } from './store.js';

describe('createDrizzleProjectConnectorsStore', () => {
  it('keeps integration kind open at the storage layer', async () => {
    const client = createClient({ url: 'file::memory:' });
    await createMinimalSchema(client);
    const db = createMetaDb(client);
    await seedProject(client);

    await client.execute({
      sql: `
        INSERT INTO project_integrations (
          project_id, kind, enabled, status, config_json, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      args: ['project_1', 'future-crm', 1, 'configured', '{}', 1, 1],
    });

    const store = createDrizzleProjectConnectorsStore({ db });
    await expect(store.list({ projectId: 'project_1' })).resolves.toMatchObject([
      { kind: 'future-crm', config: {} },
    ]);
  });

  it('preserves opaque configuration and separates omitted secrets from explicit removal', async () => {
    const client = createClient({ url: 'file::memory:' });
    try {
      await createMinimalSchema(client);
      await seedProject(client);
      const store = createDrizzleProjectConnectorsStore({ db: createMetaDb(client) });
      const input = {
        projectId: 'project_1',
        kind: 'future-crm',
        enabled: true,
        config: { nested: { key: 'value' }, list: [1, 2] },
      };
      await store.upsert({ ...input, encryptedSecret: 'old-secret' });
      await store.upsert({ ...input, encryptedSecret: undefined });
      expect(await store.getCredential(input)).toMatchObject({
        encryptedSecret: 'old-secret',
        config: input.config,
      });
      expect(
        await store.compareAndSwapSecret({
          projectId: input.projectId,
          kind: input.kind,
          expectedEncryptedSecret: 'stale-secret',
          encryptedSecret: 'wrong',
          updatedAt: 5,
        }),
      ).toBe(false);
      expect(
        await store.compareAndSwapSecret({
          projectId: input.projectId,
          kind: input.kind,
          expectedEncryptedSecret: 'old-secret',
          encryptedSecret: 'new-secret',
          updatedAt: 6,
        }),
      ).toBe(true);
      await store.upsert({ ...input, encryptedSecret: null });
      expect(await store.getCredential(input)).toMatchObject({
        encryptedSecret: null,
        config: input.config,
      });
      expect(await store.list(input)).toMatchObject([{ hasSecret: false }]);
    } finally {
      client.close();
    }
  });

  it('updates only the enabled flag and leaves config and secret untouched', async () => {
    const client = createClient({ url: 'file::memory:' });
    await createMinimalSchema(client);
    const db = createMetaDb(client);
    await seedProject(client);
    const store = createDrizzleProjectConnectorsStore({ db });

    await store.upsert({
      projectId: 'project_1',
      kind: 'jira',
      enabled: true,
      config: {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: 'ENG',
        defaultIssueType: 'Bug',
      },
      encryptedSecret: 'encrypted-jira-secret',
    });

    const paused = await store.setEnabled({
      projectId: 'project_1',
      kind: 'jira',
      enabled: false,
    });

    expect(paused).toMatchObject({
      kind: 'jira',
      enabled: false,
      hasSecret: true,
      config: {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: 'ENG',
        defaultIssueType: 'Bug',
      },
    });

    await expect(
      store.setEnabled({ projectId: 'project_1', kind: 'github', enabled: false }),
    ).resolves.toBeNull();

    const records = await store.list({ projectId: 'project_1' });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ kind: 'jira', enabled: false });
  });

  it('persists integration kinds supported by core', async () => {
    const client = createClient({ url: 'file::memory:' });
    await createMinimalSchema(client);
    const db = createMetaDb(client);
    await seedProject(client);
    const store = createDrizzleProjectConnectorsStore({ db });

    await store.upsert({
      projectId: 'project_1',
      kind: 'github',
      enabled: true,
      config: {
        accountName: 'Acme GitHub',
        defaultOwner: 'acme',
        defaultRepo: 'app',
      },
      encryptedSecret: 'encrypted-github-secret',
    });

    await store.upsert({
      projectId: 'project_1',
      kind: 'gitlab',
      enabled: true,
      config: {
        instanceUrl: 'https://gitlab.com',
        accountName: 'Acme GitLab',
        defaultNamespace: 'acme/platform',
        defaultProject: 'api',
      },
      encryptedSecret: 'encrypted-gitlab-secret',
    });

    await store.upsert({
      projectId: 'project_1',
      kind: 'linear',
      enabled: true,
      config: {
        workspaceName: 'Acme Linear',
        defaultTeamId: 'ENG',
        defaultProjectId: 'project_123',
      },
      encryptedSecret: 'encrypted-linear-secret',
    });

    await store.upsert({
      projectId: 'project_1',
      kind: 'jira',
      enabled: false,
      config: {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: 'ENG',
        defaultIssueType: 'Bug',
      },
      encryptedSecret: null,
    });

    await store.upsert({
      projectId: 'project_1',
      kind: 'huggingface',
      enabled: true,
      config: {
        accountName: 'acme',
        defaultRepo: 'findings-dataset',
      },
      encryptedSecret: 'encrypted-huggingface-secret',
    });

    const records = await store.list({ projectId: 'project_1' });

    expect(records.map((record) => record.kind).sort()).toEqual([
      'github',
      'gitlab',
      'huggingface',
      'jira',
      'linear',
    ]);
    expect(records.find((record) => record.kind === 'github')).toMatchObject({
      kind: 'github',
      enabled: true,
      config: {
        accountName: 'Acme GitHub',
        defaultOwner: 'acme',
        defaultRepo: 'app',
      },
      hasSecret: true,
    });
    expect(records.find((record) => record.kind === 'gitlab')).toMatchObject({
      kind: 'gitlab',
      enabled: true,
      config: {
        instanceUrl: 'https://gitlab.com',
        accountName: 'Acme GitLab',
        defaultNamespace: 'acme/platform',
        defaultProject: 'api',
      },
      hasSecret: true,
    });
    expect(records.find((record) => record.kind === 'linear')).toMatchObject({
      kind: 'linear',
      enabled: true,
      config: {
        workspaceName: 'Acme Linear',
        defaultTeamId: 'ENG',
        defaultProjectId: 'project_123',
      },
      hasSecret: true,
    });
    expect(records.find((record) => record.kind === 'jira')).toMatchObject({
      kind: 'jira',
      enabled: false,
      config: {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: 'ENG',
        defaultIssueType: 'Bug',
      },
      hasSecret: false,
    });
    expect(records.find((record) => record.kind === 'huggingface')).toMatchObject({
      kind: 'huggingface',
      enabled: true,
      config: {
        accountName: 'acme',
        defaultRepo: 'findings-dataset',
      },
      hasSecret: true,
    });
  });
});

async function createMinimalSchema(client: ReturnType<typeof createClient>): Promise<void> {
  await client.execute(`
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'standard',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )
  `);
  await client.execute(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      raw_payload_retention_days INTEGER NOT NULL DEFAULT 30,
      archive_enabled INTEGER NOT NULL DEFAULT 1,
      default_dashboard_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER,
      UNIQUE(org_id, slug),
      UNIQUE(id, org_id)
    )
  `);
  await client.execute(`
    CREATE TABLE project_integrations (
      project_id TEXT NOT NULL REFERENCES projects(id),
      kind TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'configured',
      config_json TEXT NOT NULL DEFAULT '{}',
      encrypted_secret TEXT,
      last_sync_at INTEGER,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(project_id, kind),
      CONSTRAINT project_integrations_status_check
        CHECK(status in ('not_configured', 'configured', 'error'))
    )
  `);
}

async function seedProject(client: ReturnType<typeof createClient>): Promise<void> {
  await client.execute({
    sql: `
      INSERT INTO organizations (id, slug, name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `,
    args: ['org_1', 'org-1', 'Org 1', 1, 1],
  });
  await client.execute({
    sql: `
      INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
    args: ['project_1', 'org_1', 'project-1', 'Project 1', 1, 1],
  });
}
