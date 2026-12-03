import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { sha256Base64Url } from '@provon/auth/crypto/material';
import { describe, expect, it } from 'vitest';
import {
  acceptOrganizationInvitation,
  createOrganizationInvitation,
  removeOrganizationMember,
  revokeOrganizationInvitation,
  updateOrganizationMemberRole,
} from './organization-settings.js';

describe('organization settings membership writes', () => {
  it('keeps an owner when another owner disappears before a demotion write', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedTwoOwners(client);

    const racingClient = beforeMembershipWrite(client, async () => {
      await client.execute("DELETE FROM organization_memberships WHERE id = 'member_b'");
    });

    await expect(
      updateOrganizationMemberRole(racingClient, {
        organizationId: 'org_1',
        memberId: 'member_a',
        role: 'ADMIN',
        now: 2,
      }),
    ).rejects.toThrow('Cannot remove or demote the last owner of an organization');

    await expect(memberRole(client, 'member_a')).resolves.toBe('OWNER');
    await expect(ownerCount(client)).resolves.toBe(1);
  });

  it('keeps an owner when another owner disappears before a removal write', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedTwoOwners(client);

    const racingClient = beforeMembershipWrite(client, async () => {
      await client.execute("DELETE FROM organization_memberships WHERE id = 'member_b'");
    });

    await expect(
      removeOrganizationMember(racingClient, {
        organizationId: 'org_1',
        memberId: 'member_a',
      }),
    ).rejects.toThrow('Cannot remove or demote the last owner of an organization');

    await expect(memberRole(client, 'member_a')).resolves.toBe('OWNER');
    await expect(ownerCount(client)).resolves.toBe(1);
  });

  it('accepts valid membership invitations without external gating', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedOneOwner(client);

    const token = 'invitation-token';
    await createOrganizationInvitation(client, {
      id: 'invite_1',
      organizationId: 'org_1',
      email: 'c@example.com',
      role: 'MEMBER',
      tokenHash: await sha256Base64Url(token),
      inviterUserId: 'user_a',
      expiresAt: 10_000,
      now: 2,
    });
    await seedSecondOwner(client);

    await expect(
      acceptOrganizationInvitation(client, {
        tokenHash: await sha256Base64Url(token),
        userId: 'user_c',
        now: 3,
      }),
    ).resolves.toEqual({ organizationId: 'org_1', role: 'MEMBER' });
  });

  it('preserves the invitation when the member cap is reached and allows acceptance after a seat is freed', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedOneOwner(client);
    const tokenHash = await sha256Base64Url('limited-invitation');
    await createOrganizationInvitation(client, {
      id: 'invite_limited',
      organizationId: 'org_1',
      email: 'new@example.com',
      role: 'VIEWER',
      tokenHash,
      inviterUserId: 'user_a',
      expiresAt: 10_000,
      now: 2,
      maxMembers: 2,
    });
    await seedSecondOwner(client);
    await expect(
      acceptOrganizationInvitation(client, {
        tokenHash,
        userId: 'user_new',
        now: 3,
        maxMembers: 2,
      }),
    ).rejects.toMatchObject({ limit: 2 });
    expect(
      (
        await client.execute(
          "SELECT accepted_at FROM organization_invitations WHERE id = 'invite_limited'",
        )
      ).rows[0]?.['accepted_at'],
    ).toBeNull();
    await client.execute("DELETE FROM organization_memberships WHERE id = 'member_b'");
    await expect(
      acceptOrganizationInvitation(client, {
        tokenHash,
        userId: 'user_new',
        now: 4,
        maxMembers: 2,
      }),
    ).resolves.toEqual({ organizationId: 'org_1', role: 'VIEWER' });
    await expect(membershipCount(client, 'user_new')).resolves.toBe(1);
  });

  it('checks member capacity inside the claim even when another membership appears after the initial read', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedOneOwner(client);
    const tokenHash = await sha256Base64Url('capacity-race');
    await createOrganizationInvitation(client, {
      id: 'invite_cap_race',
      organizationId: 'org_1',
      email: 'new@example.com',
      role: 'MEMBER',
      tokenHash,
      inviterUserId: 'user_a',
      expiresAt: 10_000,
      now: 2,
    });
    const racing = beforeInvitationBatch(client, () => seedSecondOwner(client));
    await expect(
      acceptOrganizationInvitation(racing, {
        tokenHash,
        userId: 'user_race',
        now: 3,
        maxMembers: 2,
      }),
    ).rejects.toMatchObject({ limit: 2 });
    await expect(membershipCount(client, 'user_race')).resolves.toBe(0);
    expect(
      (
        await client.execute(
          "SELECT accepted_at FROM organization_invitations WHERE id = 'invite_cap_race'",
        )
      ).rows[0]?.['accepted_at'],
    ).toBeNull();
  });

  it('admits only one of two concurrent acceptances competing for the last seat', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedOneOwner(client);
    for (const id of ['first', 'second'])
      await createOrganizationInvitation(client, {
        id,
        organizationId: 'org_1',
        email: `${id}@example.com`,
        role: 'MEMBER',
        tokenHash: id,
        inviterUserId: 'user_a',
        expiresAt: 10_000,
        now: 2,
      });
    const results = await Promise.allSettled(
      ['first', 'second'].map((id) =>
        acceptOrganizationInvitation(client, {
          tokenHash: id,
          userId: `user_${id}`,
          now: 3,
          maxMembers: 2,
        }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const memberships = await client.execute(
      "SELECT COUNT(*) AS count FROM organization_memberships WHERE org_id = 'org_1'",
    );
    expect(Number(memberships.rows[0]?.['count'])).toBe(2);
  });

  it('rejects an invitation at capacity but does not charge pending invitations as seats', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedOneOwner(client);
    for (const id of ['one', 'two'])
      await createOrganizationInvitation(client, {
        id,
        organizationId: 'org_1',
        email: `${id}@example.com`,
        role: 'MEMBER',
        tokenHash: id,
        inviterUserId: 'user_a',
        expiresAt: 10_000,
        now: 2,
        maxMembers: 2,
      });
    await seedSecondOwner(client);
    await expect(
      createOrganizationInvitation(client, {
        id: 'three',
        organizationId: 'org_1',
        email: 'three@example.com',
        role: 'MEMBER',
        tokenHash: 'three',
        inviterUserId: 'user_a',
        expiresAt: 10_000,
        now: 2,
        maxMembers: 2,
      }),
    ).rejects.toMatchObject({ limit: 2 });
  });

  it('does not insert membership when revoke wins before the acceptance claim', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedOneOwner(client);
    const tokenHash = await sha256Base64Url('racing-invitation');
    await createOrganizationInvitation(client, {
      id: 'invite_race',
      organizationId: 'org_1',
      email: 'race@example.com',
      role: 'MEMBER',
      tokenHash,
      inviterUserId: 'user_a',
      expiresAt: 10_000,
      now: 2,
    });
    const racingClient = beforeInvitationBatch(client, async () => {
      await revokeOrganizationInvitation(client, {
        organizationId: 'org_1',
        invitationId: 'invite_race',
        now: 3,
      });
    });

    await expect(
      acceptOrganizationInvitation(racingClient, {
        tokenHash,
        userId: 'user_race',
        now: 3,
      }),
    ).rejects.toThrow('Invitation has been revoked');
    await expect(membershipCount(client, 'user_race')).resolves.toBe(0);
  });

  it('allows exactly one concurrent acceptance claim', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedOneOwner(client);
    const tokenHash = await sha256Base64Url('concurrent-invitation');
    await createOrganizationInvitation(client, {
      id: 'invite_concurrent',
      organizationId: 'org_1',
      email: 'concurrent@example.com',
      role: 'MEMBER',
      tokenHash,
      inviterUserId: 'user_a',
      expiresAt: 10_000,
      now: 2,
    });

    const results = await Promise.allSettled([
      acceptOrganizationInvitation(client, {
        tokenHash,
        userId: 'user_concurrent',
        now: 3,
      }),
      acceptOrganizationInvitation(client, {
        tokenHash,
        userId: 'user_concurrent',
        now: 3,
      }),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(String(results.find((result) => result.status === 'rejected')?.reason)).toContain(
      'Invitation has already been accepted',
    );
    await expect(membershipCount(client, 'user_concurrent')).resolves.toBe(1);
  });

  it('rejects expired acceptance and revocation without membership side effects', async () => {
    const client = createTestClient();
    await createMinimalOrganizationSettingsSchema(client);
    await seedOneOwner(client);
    const tokenHash = await sha256Base64Url('expired-invitation');
    await createOrganizationInvitation(client, {
      id: 'invite_expired',
      organizationId: 'org_1',
      email: 'expired@example.com',
      role: 'MEMBER',
      tokenHash,
      inviterUserId: 'user_a',
      expiresAt: 2,
      now: 1,
    });

    await expect(
      acceptOrganizationInvitation(client, {
        tokenHash,
        userId: 'user_expired',
        now: 3,
      }),
    ).rejects.toThrow('Invitation has expired');
    await expect(
      revokeOrganizationInvitation(client, {
        organizationId: 'org_1',
        invitationId: 'invite_expired',
        now: 3,
      }),
    ).rejects.toThrow('Invitation has expired');
    await expect(membershipCount(client, 'user_expired')).resolves.toBe(0);
  });
});

function createTestClient(): Client {
  return createClient({
    url: `file:${join(tmpdir(), `provon-organization-settings-${randomUUID()}.db`)}`,
  });
}

async function createMinimalOrganizationSettingsSchema(client: Client): Promise<void> {
  await client.batch([
    `CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE organization_memberships (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE organization_invitations (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      invited_by_user_id TEXT,
      accepted_by_user_id TEXT,
      expires_at INTEGER NOT NULL,
      accepted_at INTEGER,
      revoked_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  ]);
}

async function seedTwoOwners(client: Client): Promise<void> {
  await seedOneOwner(client);
  await seedSecondOwner(client);
}

async function seedOneOwner(client: Client): Promise<void> {
  await client.batch([
    `INSERT INTO users (id, email, name, created_at, updated_at)
     VALUES ('user_a', 'a@example.com', 'User A', 1, 1)`,
    `INSERT INTO organization_memberships (id, org_id, user_id, role, created_at, updated_at)
     VALUES ('member_a', 'org_1', 'user_a', 'OWNER', 1, 1)`,
  ]);
}

async function seedSecondOwner(client: Client): Promise<void> {
  await client.batch([
    `INSERT INTO users (id, email, name, created_at, updated_at)
     VALUES ('user_b', 'b@example.com', 'User B', 1, 1)`,
    `INSERT INTO organization_memberships (id, org_id, user_id, role, created_at, updated_at)
     VALUES ('member_b', 'org_1', 'user_b', 'OWNER', 1, 1)`,
  ]);
}

function beforeMembershipWrite(client: Client, beforeWrite: () => Promise<void>): SqlExecutor {
  let handled = false;
  return {
    async execute(stmt) {
      const sql = typeof stmt === 'string' ? stmt : stmt.sql;
      if (!handled && isMembershipMutation(sql)) {
        handled = true;
        await beforeWrite();
      }
      return client.execute(stmt);
    },
    batch: (stmts, mode) => client.batch(stmts, mode),
    close: () => client.close(),
  };
}

function beforeInvitationBatch(client: Client, beforeBatch: () => Promise<void>): SqlExecutor {
  let handled = false;
  return {
    execute: (stmt) => client.execute(stmt),
    async batch(stmts, mode) {
      if (!handled) {
        handled = true;
        await beforeBatch();
      }
      return client.batch(stmts, mode);
    },
    close: () => client.close(),
  };
}

function isMembershipMutation(sql: string): boolean {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  return (
    normalized.startsWith('UPDATE organization_memberships') ||
    normalized.startsWith('DELETE FROM organization_memberships')
  );
}

async function memberRole(client: Client, memberId: string): Promise<string | null> {
  const result = await client.execute({
    sql: 'SELECT role FROM organization_memberships WHERE id = ?',
    args: [memberId],
  });
  return result.rows[0] ? String(result.rows[0]['role']) : null;
}

async function ownerCount(client: Client): Promise<number> {
  const result = await client.execute(
    "SELECT COUNT(*) AS count FROM organization_memberships WHERE org_id = 'org_1' AND role = 'OWNER'",
  );
  return Number(result.rows[0]?.['count'] ?? 0);
}

async function membershipCount(client: Client, userId: string): Promise<number> {
  const result = await client.execute({
    sql: 'SELECT COUNT(*) AS count FROM organization_memberships WHERE user_id = ?',
    args: [userId],
  });
  return Number(result.rows[0]?.['count'] ?? 0);
}
