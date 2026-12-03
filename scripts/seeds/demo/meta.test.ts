import { describe, expect, it } from 'vitest';
import { createClient } from '@libsql/client';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyPassword } from '@provon/auth/credentials/password';
import { createMetaDb, metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { TEST_ACCOUNT_EMAIL, TEST_ACCOUNT_PASSWORD, USERS } from './seed-data.js';
import { seedDemoMemberships, seedDemoUsers, seedTestAccount, seedWorkspace } from './meta.js';

describe('seedTestAccount', () => {
  it('stores a credential accepted by the authentication domain', async () => {
    const inserted = new Map<object, unknown>();
    const db = {
      insert(table: object) {
        return {
          values(value: unknown) {
            inserted.set(table, value);
            return Promise.resolve();
          },
        };
      },
    } as unknown as MetaDb;

    const account = await seedTestAccount(db, 'org_test', ['pro_test']);
    const credential = inserted.get(metaSchema.authPasswordCredentials) as
      | typeof metaSchema.authPasswordCredentials.$inferInsert
      | undefined;

    expect(account).toEqual({
      email: 'demo@provon.dev',
      password: 'provon123',
      projectId: 'pro_test',
      role: 'OWNER',
    });
    expect(account.email).toBe(TEST_ACCOUNT_EMAIL);
    expect(credential).toBeDefined();
    await expect(
      verifyPassword(TEST_ACCOUNT_PASSWORD, {
        passwordHash: credential!.passwordHash,
        passwordSalt: credential!.passwordSalt,
        passwordIterations: credential!.passwordIterations,
      }),
    ).resolves.toBe(true);
  });
});

describe('seedDemoMemberships', () => {
  it('assigns roles that tell a coherent team story against a real store', () => {
    return (async () => {
      const directory = await mkdtemp(join(tmpdir(), 'provon-demo-meta-'));
      const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
      const db = createMetaDb(client);
      const organizationId = 'org_demo_memberships';
      const projectId = 'pro_demo_memberships';
      try {
        await applyMetaDbMigrations(client);
        await seedWorkspace(db, organizationId, projectId);
        await seedDemoUsers(db);
        await seedDemoMemberships(db, organizationId, [projectId]);

        const orgMembers = await db.select().from(metaSchema.organizationMemberships);
        const projectMembers = await db.select().from(metaSchema.projectMemberships);
        expect(orgMembers).toHaveLength(USERS.length);
        expect(projectMembers).toHaveLength(USERS.length);

        const roleByEmail = new Map(
          orgMembers.map((membership) => {
            const user = USERS.find((candidate) => candidate.id === membership.userId);
            return [user!.email, membership.role] as const;
          }),
        );
        // The QA/admin demo user is an admin, not a viewer, and the analyst is
        // a read-only viewer.
        expect(roleByEmail.get('jordan.lee@provon.dev')).toBe('ADMIN');
        expect(roleByEmail.get('sam.okafor@provon.dev')).toBe('MEMBER');
        expect(roleByEmail.get('priya.nair@provon.dev')).toBe('VIEWER');
        expect(roleByEmail.get('elena.rossi@provon.dev')).toBe('ADMIN');

        // Project membership mirrors the org role for every demo user.
        for (const membership of projectMembers) {
          const user = USERS.find((candidate) => candidate.id === membership.userId)!;
          expect(membership.role).toBe(roleByEmail.get(user.email));
        }
      } finally {
        client.close();
        await rm(directory, { recursive: true, force: true });
      }
    })();
  });
});
