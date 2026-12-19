import { and, inArray, isNotNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { MetaDb } from '../db/meta-db.js';
import {
  authEmailTokens,
  userAccessGrants,
  userAuthorizationCodes,
  agentExecutionEvents,
  agentExecutions,
  diagnosticBackfills,
  findingConversations,
  findingHandoffs,
  findingObservationRelations,
  findingReviewHistory,
  findingWorkItems,
  findings,
  organizationInvitations,
  playgroundAgents,
  playgrounds,
  projects,
  webhookDeliveries,
} from '../schema/index.js';
import { DrizzleMemoryStore } from '../memory/memory-store.js';

export interface MetaStoreMaintenanceResult {
  authEmailTokens: number;
  userAccessGrants: number;
  userAuthorizationCodes: number;
  organizationInvitations: number;
  agentExecutions: number;
  diagnosticBackfills: number;
  findingObservationRelations: number;
  playgroundAgents: number;
  playgrounds: number;
  webhookDeliveries: number;
  projectChildRows: number;
  projects: number;
  memoriesExpired: number;
}

export interface MetaStoreMaintenanceOptions {
  now?: number;
  batchSize?: number;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * Deletes bounded batches of transient meta-store records.
 *
 * The caller may invoke this repeatedly. Every predicate is age-based and
 * idempotent, so a failed maintenance run can safely resume on the next tick.
 */
export async function runMetaStoreMaintenance(
  db: MetaDb,
  options: MetaStoreMaintenanceOptions = {},
): Promise<MetaStoreMaintenanceResult> {
  const now = options.now ?? Date.now();
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 1_000, 10_000));
  const consumedTokenCutoff = now - 7 * DAY_MS;
  const shortHistoryCutoff = now - 30 * DAY_MS;
  const analysisHistoryCutoff = now - 90 * DAY_MS;
  const deletedProjectPurgeCutoff = now - 400 * DAY_MS;

  const expiredAuthEmailTokenCount = await deleteBatch(
    db,
    authEmailTokens,
    lt(authEmailTokens.expiresAt, now),
    batchSize,
  );
  const consumedAuthEmailTokenCount = await deleteBatch(
    db,
    authEmailTokens,
    and(isNotNull(authEmailTokens.consumedAt), lt(authEmailTokens.consumedAt, consumedTokenCutoff)),
    batchSize,
  );
  const userAuthorizationCodeCount = await deleteBatch(
    db,
    userAuthorizationCodes,
    or(
      lt(userAuthorizationCodes.expiresAt, now),
      and(
        isNotNull(userAuthorizationCodes.consumedAt),
        lt(userAuthorizationCodes.consumedAt, consumedTokenCutoff),
      ),
    ),
    batchSize,
  );
  const userAccessGrantCount = await deleteBatch(
    db,
    userAccessGrants,
    or(
      lt(userAccessGrants.refreshTokenExpiresAt, now),
      and(
        isNotNull(userAccessGrants.revokedAt),
        lt(userAccessGrants.revokedAt, consumedTokenCutoff),
      ),
    ),
    batchSize,
  );
  const invitationCount = await deleteBatch(
    db,
    organizationInvitations,
    lt(organizationInvitations.expiresAt, shortHistoryCutoff),
    batchSize,
  );
  const agentExecutionCount = await deleteBatch(
    db,
    agentExecutions,
    lt(agentExecutions.updatedAt, shortHistoryCutoff),
    batchSize,
  );
  const analysisBackfillCount = await deleteBatch(
    db,
    diagnosticBackfills,
    and(
      inArray(diagnosticBackfills.status, ['completed', 'failed']),
      isNotNull(diagnosticBackfills.finishedAt),
      lt(diagnosticBackfills.finishedAt, analysisHistoryCutoff),
    ),
    batchSize,
  );
  const staleObservationRelationCount = await deleteBatch(
    db,
    findingObservationRelations,
    sql`NOT EXISTS (
      SELECT 1 FROM ${findings} AS root
      WHERE root.project_id = ${findingObservationRelations.projectId}
        AND root.id = ${findingObservationRelations.rootFindingId}
        AND root.analysis_revision = ${findingObservationRelations.analysisRevision}
    ) OR NOT EXISTS (
      SELECT 1 FROM ${findings} AS symptom
      WHERE symptom.project_id = ${findingObservationRelations.projectId}
        AND symptom.id = ${findingObservationRelations.symptomFindingId}
        AND symptom.analysis_revision = ${findingObservationRelations.analysisRevision}
    )`,
    batchSize,
  );
  const playgroundAgentCount = await deleteBatch(
    db,
    playgroundAgents,
    lt(playgroundAgents.updatedAt, shortHistoryCutoff),
    batchSize,
  );
  const playgroundCount = await deleteBatch(
    db,
    playgrounds,
    and(
      lt(playgrounds.updatedAt, shortHistoryCutoff),
      sql`NOT EXISTS (
        SELECT 1
        FROM ${playgroundAgents}
        WHERE ${playgroundAgents.projectId} = ${playgrounds.projectId}
          AND ${playgroundAgents.playgroundId} = ${playgrounds.id}
      )`,
    ),
    batchSize,
  );

  // Delivery rows are a queue log: terminal rows are pruned by age, while
  // pending rows are live retry state (a disabled endpoint postpones them
  // indefinitely) and must survive regardless of how old their last attempt is.
  const webhookDeliveryCount = await deleteBatch(
    db,
    webhookDeliveries,
    and(
      inArray(webhookDeliveries.status, ['succeeded', 'failed']),
      lt(webhookDeliveries.updatedAt, shortHistoryCutoff),
    ),
    batchSize,
  );

  // After a long soft-delete grace window, before deleting a project parent,
  // drain the high-volume descendants in bounded batches so a single statement
  // never inherits an unbounded cascade. Low-volume descendants remain
  // protected by the project foreign-key cascade.
  const expiredProjectCondition = and(
    isNotNull(projects.deletedAt),
    lt(projects.deletedAt, deletedProjectPurgeCutoff),
  );
  const projectChildRows = await deleteExpiredProjectChildren(
    db,
    expiredProjectCondition,
    batchSize,
  );
  const projectCount = await deleteBatch(
    db,
    projects,
    and(
      expiredProjectCondition,
      sql`NOT EXISTS (SELECT 1 FROM ${findingWorkItems} WHERE ${findingWorkItems.projectId} = ${projects.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${findingHandoffs} WHERE ${findingHandoffs.projectId} = ${projects.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${findingObservationRelations} WHERE ${findingObservationRelations.projectId} = ${projects.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${findingConversations} WHERE ${findingConversations.projectId} = ${projects.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${findingReviewHistory} WHERE ${findingReviewHistory.projectId} = ${projects.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${findings} WHERE ${findings.projectId} = ${projects.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${agentExecutionEvents} WHERE ${agentExecutionEvents.projectId} = ${projects.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${agentExecutions} WHERE ${agentExecutions.projectId} = ${projects.id})`,
    ),
    batchSize,
  );

  // TTL memories transition active -> expired. Read paths also enforce expiry
  // inline, so this sweep only keeps persisted status and library counts honest.
  const memoriesExpired = await new DrizzleMemoryStore(db).expireMemories(now, batchSize);

  return {
    authEmailTokens: expiredAuthEmailTokenCount + consumedAuthEmailTokenCount,
    userAccessGrants: userAccessGrantCount,
    userAuthorizationCodes: userAuthorizationCodeCount,
    organizationInvitations: invitationCount,
    agentExecutions: agentExecutionCount,
    diagnosticBackfills: analysisBackfillCount,
    findingObservationRelations: staleObservationRelationCount,
    playgroundAgents: playgroundAgentCount,
    playgrounds: playgroundCount,
    webhookDeliveries: webhookDeliveryCount,
    projectChildRows,
    projects: projectCount,
    memoriesExpired,
  };
}

async function deleteExpiredProjectChildren(
  db: MetaDb,
  projectCondition: SQL | undefined,
  batchSize: number,
): Promise<number> {
  if (!projectCondition) return 0;
  const expiredProjectIds = sql`SELECT ${projects.id} FROM ${projects} WHERE ${projectCondition}`;
  const tables: Array<{
    table: SQLiteTable;
    projectId: AnySQLiteColumn;
    additionalCondition?: SQL;
  }> = [
    { table: findingWorkItems, projectId: findingWorkItems.projectId },
    { table: findingHandoffs, projectId: findingHandoffs.projectId },
    { table: findingObservationRelations, projectId: findingObservationRelations.projectId },
    { table: findingConversations, projectId: findingConversations.projectId },
    { table: findingReviewHistory, projectId: findingReviewHistory.projectId },
    {
      table: findings,
      projectId: findings.projectId,
      additionalCondition: sql`NOT EXISTS (
        SELECT 1 FROM ${findingWorkItems}
        WHERE ${findingWorkItems.projectId} = ${findings.projectId}
          AND ${findingWorkItems.findingId} = ${findings.id}
      ) AND NOT EXISTS (
        SELECT 1 FROM ${findingHandoffs}
        WHERE ${findingHandoffs.projectId} = ${findings.projectId}
          AND ${findingHandoffs.findingId} = ${findings.id}
      ) AND NOT EXISTS (
        SELECT 1 FROM ${findingObservationRelations}
        WHERE ${findingObservationRelations.projectId} = ${findings.projectId}
          AND (${findingObservationRelations.rootFindingId} = ${findings.id}
            OR ${findingObservationRelations.symptomFindingId} = ${findings.id})
      ) AND NOT EXISTS (
        SELECT 1 FROM ${findingConversations}
        WHERE ${findingConversations.projectId} = ${findings.projectId}
          AND ${findingConversations.findingId} = ${findings.id}
      )`,
    },
    { table: agentExecutionEvents, projectId: agentExecutionEvents.projectId },
    {
      table: agentExecutions,
      projectId: agentExecutions.projectId,
      additionalCondition: sql`NOT EXISTS (
        SELECT 1 FROM ${agentExecutionEvents}
        WHERE ${agentExecutionEvents.projectId} = ${agentExecutions.projectId}
          AND ${agentExecutionEvents.executionId} = ${agentExecutions.id}
      )`,
    },
  ];
  let deleted = 0;
  for (const entry of tables) {
    deleted += await deleteBatch(
      db,
      entry.table,
      and(sql`${entry.projectId} IN (${expiredProjectIds})`, entry.additionalCondition),
      batchSize,
    );
  }
  return deleted;
}

async function deleteBatch(
  db: MetaDb,
  table: SQLiteTable,
  condition: SQL | undefined,
  batchSize: number,
): Promise<number> {
  if (!condition) return 0;
  const deleted = await db
    .delete(table)
    .where(
      sql`rowid IN (
        SELECT rowid
        FROM ${table}
        WHERE ${condition}
        LIMIT ${batchSize}
      )`,
    )
    .returning({ rowid: sql<number>`rowid` });
  return deleted.length;
}
