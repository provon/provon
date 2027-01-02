import { createClient, type Client } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { loadWorkspaceSessionStateForUser } from './summary-store.js';

const SCHEMA = [
  `CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL DEFAULT '', name TEXT, image TEXT, session_valid_after INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE organizations (
    id TEXT PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'standard', created_at INTEGER NOT NULL, deleted_at INTEGER
  )`,
  `CREATE TABLE organization_memberships (
    id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL
  )`,
  `CREATE TABLE projects (
    id TEXT PRIMARY KEY, org_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL,
    created_at INTEGER NOT NULL, deleted_at INTEGER, activated_at INTEGER
  )`,
  `CREATE TABLE project_memberships (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL
  )`,
];

async function seedClient(): Promise<Client> {
  const client = createClient({ url: 'file::memory:' });
  await client.batch(
    [
      ...SCHEMA,
      `INSERT INTO users (id, email, name, image) VALUES ('user_1', 'alex@example.com', 'Alex', NULL)`,
    ],
    'write',
  );
  return client;
}

async function seedProject(client: Client, projectId: string, role: string): Promise<void> {
  await client.batch(
    [
      `INSERT OR IGNORE INTO organizations (id, slug, name, created_at)
     VALUES ('org_1', 'acme', 'Acme', 1)`,
      `INSERT OR IGNORE INTO organization_memberships (id, org_id, user_id, role)
     VALUES ('om_1', 'org_1', 'user_1', 'OWNER')`,
      {
        sql: `INSERT INTO projects (id, org_id, slug, name, created_at, activated_at)
            VALUES (?, 'org_1', ?, ?, 1, 1)`,
        args: [projectId, projectId, projectId],
      },
      {
        sql: `INSERT INTO project_memberships (id, project_id, user_id, role)
            VALUES (?, ?, 'user_1', ?)`,
        args: [`pm_${projectId}`, projectId, role],
      },
    ],
    'write',
  );
}

describe('loadWorkspaceSessionStateForUser', () => {
  it('reads current profile fields so saved account changes reach the session', async () => {
    const client = await seedClient();
    try {
      const db = createMetaDb(client);
      expect(await loadWorkspaceSessionStateForUser(db, 'user_1')).toMatchObject({
        name: 'Alex',
        email: 'alex@example.com',
        image: null,
      });
      await client.execute(`UPDATE users SET name = 'Alex Morgan' WHERE id = 'user_1'`);
      expect(await loadWorkspaceSessionStateForUser(db, 'user_1')).toMatchObject({
        name: 'Alex Morgan',
      });
    } finally {
      client.close();
    }
  });

  it('reflects organization and project creation on the next lookup without revoking the session', async () => {
    const client = await seedClient();
    try {
      const db = createMetaDb(client);
      expect((await loadWorkspaceSessionStateForUser(db, 'user_1'))?.organizations).toEqual([]);
      await seedProject(client, 'project_1', 'VIEWER');
      const state = await loadWorkspaceSessionStateForUser(db, 'user_1');
      expect(state?.sessionValidAfter).toBe(0);
      expect(state?.organizations[0]?.role).toBe('OWNER');
      expect(state?.organizations[0]?.projects).toMatchObject([
        { id: 'project_1', role: 'VIEWER' },
      ]);
      await seedProject(client, 'project_2', 'MEMBER');
      expect(
        (await loadWorkspaceSessionStateForUser(db, 'user_1'))?.organizations[0]?.projects,
      ).toHaveLength(2);
    } finally {
      client.close();
    }
  });

  it('reflects role changes, membership removal and deleted projects immediately', async () => {
    const client = await seedClient();
    try {
      await seedProject(client, 'project_1', 'ADMIN');
      const db = createMetaDb(client);
      expect(
        (await loadWorkspaceSessionStateForUser(db, 'user_1'))?.organizations[0]?.projects[0]?.role,
      ).toBe('ADMIN');
      await client.execute(`UPDATE project_memberships SET role = 'VIEWER'`);
      expect(
        (await loadWorkspaceSessionStateForUser(db, 'user_1'))?.organizations[0]?.projects[0]?.role,
      ).toBe('VIEWER');
      await client.execute(`UPDATE projects SET deleted_at = 2`);
      expect(
        (await loadWorkspaceSessionStateForUser(db, 'user_1'))?.organizations[0]?.projects,
      ).toEqual([]);
      await client.execute(`DELETE FROM organization_memberships`);
      expect((await loadWorkspaceSessionStateForUser(db, 'user_1'))?.organizations).toEqual([]);
    } finally {
      client.close();
    }
  });

  it('reads revocation checkpoints and does not retain deleted or absent users', async () => {
    const client = await seedClient();
    try {
      const db = createMetaDb(client);
      expect((await loadWorkspaceSessionStateForUser(db, 'user_1'))?.sessionValidAfter).toBe(0);
      await client.execute(`UPDATE users SET session_valid_after = 5000`);
      expect((await loadWorkspaceSessionStateForUser(db, 'user_1'))?.sessionValidAfter).toBe(5000);
      await client.execute(`DELETE FROM users`);
      await expect(loadWorkspaceSessionStateForUser(db, 'user_1')).resolves.toBeNull();
      await expect(loadWorkspaceSessionStateForUser(db, 'ghost')).resolves.toBeNull();
      await client.execute(`INSERT INTO users (id) VALUES ('ghost')`);
      await expect(loadWorkspaceSessionStateForUser(db, 'ghost')).resolves.not.toBeNull();
    } finally {
      client.close();
    }
  });
});
