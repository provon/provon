import type { ObservabilityDb } from '../db/scopes.js';
import { and, asc, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { DataRetentionProject } from '@provon/observability/data-retention';

import { organizationTelemetryRetentionStates, projects } from '../schema/index.js';

/**
 * Reads the projects whose telemetry should be subject to retention pruning.
 * Lives on the meta-store (Drizzle) side because the project list is owned
 * by the metadata database (libSQL/D1); the actual deletion happens in the
 * telemetry-store package.
 *
 * The community store does not embed plan logic: active projects are retained
 * indefinitely and never pruned. Soft-deleted projects are pruned immediately
 * (`retentionDays: 0`) so a deleted project's data is cleaned up. Deployment
 * specific retention policy (per-tenant retention windows) is supplied by the
 * caller through its own neutral policy interface rather than restored here.
 */
export async function listProjectRetentionTargets(
  db: ObservabilityDb,
  nowMs: number = Date.now(),
): Promise<DataRetentionProject[]> {
  const rows = await db
    .select({
      id: projects.id,
      orgId: projects.orgId,
      deletedAt: projects.deletedAt,
    })
    .from(projects)
    .orderBy(asc(projects.id));

  return rows.flatMap((row) => {
    if (row.deletedAt === null) return [];
    return [
      {
        projectId: row.id,
        organizationId: row.orgId,
        retentionDays: 0,
        cutoffMs: nowMs,
      },
    ];
  });
}

export async function claimOrganizationRetentionCutoff(
  db: ObservabilityDb,
  input: {
    organizationId: string;
    cutoffDate: string;
    leaseOwner: string;
    now: number;
    leaseExpiresAt: number;
  },
): Promise<boolean> {
  const claimed = await db
    .insert(organizationTelemetryRetentionStates)
    .values({
      organizationId: input.organizationId,
      mutationVersion: 0,
      completedMutationVersion: 0,
      completedCutoffDate: null,
      completedAt: null,
      leaseCutoffDate: input.cutoffDate,
      leaseMutationVersion: 0,
      leaseOwner: input.leaseOwner,
      leaseExpiresAt: input.leaseExpiresAt,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .onConflictDoUpdate({
      target: organizationTelemetryRetentionStates.organizationId,
      set: {
        leaseCutoffDate: input.cutoffDate,
        leaseMutationVersion: sql`${organizationTelemetryRetentionStates.mutationVersion}`,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
        updatedAt: input.now,
      },
      setWhere: and(
        or(
          isNull(organizationTelemetryRetentionStates.completedCutoffDate),
          lt(organizationTelemetryRetentionStates.completedCutoffDate, input.cutoffDate),
          gt(
            organizationTelemetryRetentionStates.mutationVersion,
            organizationTelemetryRetentionStates.completedMutationVersion,
          ),
        ),
        or(
          isNull(organizationTelemetryRetentionStates.leaseOwner),
          lte(organizationTelemetryRetentionStates.leaseExpiresAt, input.now),
        ),
      ),
    })
    .returning({ organizationId: organizationTelemetryRetentionStates.organizationId });
  return claimed.length === 1;
}

export async function completeOrganizationRetentionCutoff(
  db: ObservabilityDb,
  input: {
    organizationId: string;
    cutoffDate: string;
    leaseOwner: string;
    completedAt: number;
  },
): Promise<boolean> {
  const completed = await db
    .update(organizationTelemetryRetentionStates)
    .set({
      completedMutationVersion: sql`${organizationTelemetryRetentionStates.leaseMutationVersion}`,
      completedCutoffDate: input.cutoffDate,
      completedAt: input.completedAt,
      leaseCutoffDate: null,
      leaseMutationVersion: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: input.completedAt,
    })
    .where(
      and(
        eq(organizationTelemetryRetentionStates.organizationId, input.organizationId),
        eq(organizationTelemetryRetentionStates.leaseCutoffDate, input.cutoffDate),
        eq(organizationTelemetryRetentionStates.leaseOwner, input.leaseOwner),
        gt(organizationTelemetryRetentionStates.leaseExpiresAt, input.completedAt),
      ),
    )
    .returning({ organizationId: organizationTelemetryRetentionStates.organizationId });
  return completed.length === 1;
}

export async function releaseOrganizationRetentionCutoff(
  db: ObservabilityDb,
  input: {
    organizationId: string;
    cutoffDate: string;
    leaseOwner: string;
    releasedAt: number;
  },
): Promise<boolean> {
  const released = await db
    .update(organizationTelemetryRetentionStates)
    .set({
      leaseCutoffDate: null,
      leaseMutationVersion: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: input.releasedAt,
    })
    .where(
      and(
        eq(organizationTelemetryRetentionStates.organizationId, input.organizationId),
        eq(organizationTelemetryRetentionStates.leaseCutoffDate, input.cutoffDate),
        eq(organizationTelemetryRetentionStates.leaseOwner, input.leaseOwner),
      ),
    )
    .returning({ organizationId: organizationTelemetryRetentionStates.organizationId });
  return released.length === 1;
}

export async function markOrganizationTelemetryMutation(
  db: ObservabilityDb,
  input: {
    organizationId: string;
    oldestEventDate: string;
    mutatedAt: number;
  },
): Promise<void> {
  await db
    .insert(organizationTelemetryRetentionStates)
    .values({
      organizationId: input.organizationId,
      mutationVersion: 1,
      completedMutationVersion: 0,
      completedCutoffDate: null,
      completedAt: null,
      leaseCutoffDate: null,
      leaseMutationVersion: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      createdAt: input.mutatedAt,
      updatedAt: input.mutatedAt,
    })
    .onConflictDoUpdate({
      target: organizationTelemetryRetentionStates.organizationId,
      set: {
        mutationVersion: sql`${organizationTelemetryRetentionStates.mutationVersion} + 1`,
        updatedAt: input.mutatedAt,
      },
      setWhere: or(
        gt(organizationTelemetryRetentionStates.leaseCutoffDate, input.oldestEventDate),
        gt(organizationTelemetryRetentionStates.completedCutoffDate, input.oldestEventDate),
      ),
    });
}
