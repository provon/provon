import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import {
  claimOrganizationRetentionCutoff,
  completeOrganizationRetentionCutoff,
  listProjectRetentionTargets,
  markOrganizationTelemetryMutation,
  releaseOrganizationRetentionCutoff,
} from './project-retention-store.js';

describe('listProjectRetentionTargets', () => {
  it('keeps active projects and returns only soft-deleted projects for immediate cleanup', async () => {
    const client = createTestClient();
    await createRetentionTargetSchema(client);
    await client.batch([
      `INSERT INTO organizations (id, deleted_at) VALUES ('org_community', NULL)`,
      `INSERT INTO projects (id, org_id, deleted_at) VALUES ('project_active', 'org_community', NULL)`,
      `INSERT INTO projects (id, org_id, deleted_at) VALUES ('project_deleted', 'org_community', 1)`,
    ]);

    const nowMs = Date.UTC(2026, 0, 10);
    const targets = await listProjectRetentionTargets(createMetaDb(client as never), nowMs);

    expect(targets).toEqual([
      {
        projectId: 'project_deleted',
        organizationId: 'org_community',
        retentionDays: 0,
        cutoffMs: nowMs,
      },
    ]);
  });

  it('emits no external plan-specific fields on targets', async () => {
    const client = createTestClient();
    await createRetentionTargetSchema(client);
    await client.execute(
      `INSERT INTO projects (id, org_id, deleted_at) VALUES ('project_deleted', 'org_community', 1)`,
    );

    const targets = await listProjectRetentionTargets(createMetaDb(client as never), 5_000);
    expect(targets[0]).not.toHaveProperty('billingPlan');
  });
});

describe('organization retention cutoff leases', () => {
  it('completes each cutoff once and permits the next date', async () => {
    const client = createTestClient();
    await createRetentionTargetSchema(client);
    await client.execute(`INSERT INTO organizations (id, deleted_at) VALUES ('org_1', NULL)`);
    const db = createMetaDb(client as never);

    await expect(
      claimOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'worker_1',
        now: 100,
        leaseExpiresAt: 200,
      }),
    ).resolves.toBe(true);
    await expect(
      claimOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'worker_2',
        now: 150,
        leaseExpiresAt: 250,
      }),
    ).resolves.toBe(false);
    await expect(
      completeOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'worker_1',
        completedAt: 175,
      }),
    ).resolves.toBe(true);
    await expect(
      claimOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'worker_2',
        now: 180,
        leaseExpiresAt: 280,
      }),
    ).resolves.toBe(false);
    await markOrganizationTelemetryMutation(db, {
      organizationId: 'org_1',
      oldestEventDate: '2026-01-02',
      mutatedAt: 181,
    });
    await expect(
      claimOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'worker_2',
        now: 182,
        leaseExpiresAt: 282,
      }),
    ).resolves.toBe(false);
    await markOrganizationTelemetryMutation(db, {
      organizationId: 'org_1',
      oldestEventDate: '2025-12-31',
      mutatedAt: 183,
    });
    await expect(
      claimOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'worker_2',
        now: 184,
        leaseExpiresAt: 284,
      }),
    ).resolves.toBe(true);
    await expect(
      completeOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'worker_2',
        completedAt: 200,
      }),
    ).resolves.toBe(true);
    await expect(
      claimOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-02',
        leaseOwner: 'worker_3',
        now: 201,
        leaseExpiresAt: 301,
      }),
    ).resolves.toBe(true);
  });

  it('reclaims expired leases and rejects stale owners', async () => {
    const client = createTestClient();
    await createRetentionTargetSchema(client);
    await client.execute(`INSERT INTO organizations (id, deleted_at) VALUES ('org_1', NULL)`);
    const db = createMetaDb(client as never);

    await claimOrganizationRetentionCutoff(db, {
      organizationId: 'org_1',
      cutoffDate: '2026-01-01',
      leaseOwner: 'stale',
      now: 100,
      leaseExpiresAt: 200,
    });
    await expect(
      claimOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'fresh',
        now: 200,
        leaseExpiresAt: 300,
      }),
    ).resolves.toBe(true);
    await expect(
      releaseOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'stale',
        releasedAt: 210,
      }),
    ).resolves.toBe(false);
    await expect(
      completeOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'fresh',
        completedAt: 250,
      }),
    ).resolves.toBe(true);
  });

  it('releases failed cutoffs for immediate retry', async () => {
    const client = createTestClient();
    await createRetentionTargetSchema(client);
    await client.execute(`INSERT INTO organizations (id, deleted_at) VALUES ('org_1', NULL)`);
    const db = createMetaDb(client as never);

    await claimOrganizationRetentionCutoff(db, {
      organizationId: 'org_1',
      cutoffDate: '2026-01-01',
      leaseOwner: 'failed',
      now: 100,
      leaseExpiresAt: 200,
    });
    await expect(
      releaseOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'failed',
        releasedAt: 150,
      }),
    ).resolves.toBe(true);
    await expect(
      claimOrganizationRetentionCutoff(db, {
        organizationId: 'org_1',
        cutoffDate: '2026-01-01',
        leaseOwner: 'retry',
        now: 151,
        leaseExpiresAt: 251,
      }),
    ).resolves.toBe(true);
  });
});

function createTestClient(): Client {
  return createClient({
    url: `file:${join(tmpdir(), `provon-retention-targets-${randomUUID()}.db`)}`,
  });
}

async function createRetentionTargetSchema(client: Client): Promise<void> {
  await client.execute(`
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY NOT NULL,
      deleted_at INTEGER
    )
  `);
  await client.execute(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY NOT NULL,
      org_id TEXT NOT NULL,
      deleted_at INTEGER
    )
  `);
  await client.execute(`
    CREATE TABLE organization_telemetry_retention_states (
      organization_id TEXT PRIMARY KEY NOT NULL,
      mutation_version INTEGER NOT NULL DEFAULT 0,
      completed_mutation_version INTEGER NOT NULL DEFAULT 0,
      completed_cutoff_date TEXT,
      completed_at INTEGER,
      lease_cutoff_date TEXT,
      lease_mutation_version INTEGER,
      lease_owner TEXT,
      lease_expires_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
}
