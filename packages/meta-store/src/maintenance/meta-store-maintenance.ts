import { and, isNotNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { MetaDb } from '../db/meta-db.js';
import {
  authEmailTokens,
  userAccessGrants,
  userAuthorizationCodes,
  agentExecutionEvents,
  agentExecutions,
  agentTaskComments,
  agentTaskMessages,
  agentTaskQuestions,
  agentTaskRuns,
  agentTasks,
  organizationInvitations,
  playgroundAgents,
  playgrounds,
  projects,
} from '../schema/index.js';

export interface MetaStoreMaintenanceResult {
  authEmailTokens: number;
  userAccessGrants: number;
  userAuthorizationCodes: number;
  organizationInvitations: number;
  agentExecutions: number;
  playgroundAgents: number;
  playgrounds: number;
  projectChildRows: number;
  projects: number;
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
      sql`NOT EXISTS (SELECT 1 FROM ${agentExecutionEvents} WHERE ${agentExecutionEvents.projectId} = ${projects.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${agentExecutions} WHERE ${agentExecutions.projectId} = ${projects.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${agentTasks} WHERE ${agentTasks.projectId} = ${projects.id})`,
    ),
    batchSize,
  );

  return {
    authEmailTokens: expiredAuthEmailTokenCount + consumedAuthEmailTokenCount,
    userAccessGrants: userAccessGrantCount,
    userAuthorizationCodes: userAuthorizationCodeCount,
    organizationInvitations: invitationCount,
    agentExecutions: agentExecutionCount,
    playgroundAgents: playgroundAgentCount,
    playgrounds: playgroundCount,
    projectChildRows,
    projects: projectCount,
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
    { table: agentTaskMessages, projectId: agentTaskMessages.projectId },
    { table: agentTaskQuestions, projectId: agentTaskQuestions.projectId },
    { table: agentTaskComments, projectId: agentTaskComments.projectId },
    {
      table: agentTaskRuns,
      projectId: agentTaskRuns.projectId,
      additionalCondition: sql`NOT EXISTS (
        SELECT 1 FROM ${agentTaskMessages}
        WHERE ${agentTaskMessages.projectId} = ${agentTaskRuns.projectId}
          AND ${agentTaskMessages.runId} = ${agentTaskRuns.id}
      )`,
    },
    {
      table: agentTasks,
      projectId: agentTasks.projectId,
      additionalCondition: sql`NOT EXISTS (
        SELECT 1 FROM ${agentTaskMessages}
        WHERE ${agentTaskMessages.projectId} = ${agentTasks.projectId}
          AND ${agentTaskMessages.taskId} = ${agentTasks.id}
      ) AND NOT EXISTS (
        SELECT 1 FROM ${agentTaskQuestions}
        WHERE ${agentTaskQuestions.projectId} = ${agentTasks.projectId}
          AND ${agentTaskQuestions.taskId} = ${agentTasks.id}
      ) AND NOT EXISTS (
        SELECT 1 FROM ${agentTaskComments}
        WHERE ${agentTaskComments.projectId} = ${agentTasks.projectId}
          AND ${agentTaskComments.taskId} = ${agentTasks.id}
      ) AND NOT EXISTS (
        SELECT 1 FROM ${agentTaskRuns}
        WHERE ${agentTaskRuns.projectId} = ${agentTasks.projectId}
          AND ${agentTaskRuns.taskId} = ${agentTasks.id}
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
