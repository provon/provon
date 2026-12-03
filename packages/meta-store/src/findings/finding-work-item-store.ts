import type { FindingsDb } from '../db/scopes.js';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import type { FindingHandoff, FindingWorkItem } from '@provon/diagnostics/work-items';
import type {
  CompleteFindingHandoffInput,
  CreateFindingHandoffInput,
  FindingWorkItemStore,
  UpdateFindingWorkItemSnapshotInput,
} from '@provon/diagnostics/work-items';
import { findingHandoffs, findingWorkItems } from '../schema/index.js';

type HandoffRow = typeof findingHandoffs.$inferSelect;
type WorkItemRow = typeof findingWorkItems.$inferSelect;
const FINDING_QUERY_CHUNK_SIZE = 90;

export class DrizzleFindingWorkItemStore implements FindingWorkItemStore {
  constructor(private readonly db: FindingsDb) {}

  async createHandoff(
    projectId: string,
    input: CreateFindingHandoffInput,
  ): Promise<{ handoff: FindingHandoff; created: boolean }> {
    if (input.replacesWorkItemId) {
      const current = await this.getPrimaryForFinding(projectId, input.findingId);
      if (!current || current.id !== input.replacesWorkItemId) {
        const existing = await this.getCurrentHandoffForFinding(projectId, input.findingId);
        if (existing) return { handoff: existing, created: false };
        throw new Error(`Finding work item ${input.replacesWorkItemId} is not current`);
      }
      const currentHandoff = await this.getCurrentHandoffForFinding(projectId, input.findingId);
      if (currentHandoff && currentHandoff.status !== 'completed') {
        return { handoff: currentHandoff, created: false };
      }
      let inserted: HandoffRow | undefined;
      if (currentHandoff) {
        const [deactivatedRows, insertedRows] = await this.db.batch([
          this.db
            .update(findingHandoffs)
            .set({ isCurrent: false, updatedAt: input.createdAt })
            .where(
              and(
                eq(findingHandoffs.projectId, projectId),
                eq(findingHandoffs.id, currentHandoff.id),
                eq(findingHandoffs.isCurrent, true),
              ),
            )
            .returning(),
          this.db.insert(findingHandoffs).values(handoffRow(projectId, input)).returning(),
        ]);
        if (!deactivatedRows[0]) {
          throw new Error(`Finding handoff ${currentHandoff.id} was not deactivated`);
        }
        inserted = insertedRows[0];
      } else {
        const insertedRows = await this.db
          .insert(findingHandoffs)
          .values(handoffRow(projectId, input))
          .returning();
        inserted = insertedRows[0];
      }
      if (!inserted) throw new Error(`Finding handoff ${input.id} was not created`);
      return { handoff: handoffFromRow(inserted), created: true };
    }

    const rows = await this.db
      .insert(findingHandoffs)
      .values(handoffRow(projectId, input))
      .onConflictDoNothing()
      .returning();
    if (rows[0]) return { handoff: handoffFromRow(rows[0]), created: true };
    const existing = await this.getCurrentHandoffForFinding(projectId, input.findingId);
    if (!existing) throw new Error(`Finding handoff ${input.id} was not created`);
    return { handoff: existing, created: false };
  }

  async getHandoff(projectId: string, handoffId: string): Promise<FindingHandoff | null> {
    const row = await findHandoffRow(this.db, projectId, handoffId);
    return row ? handoffFromRow(row) : null;
  }

  async getCurrentHandoffForFinding(
    projectId: string,
    findingId: string,
  ): Promise<FindingHandoff | null> {
    const row = await this.db
      .select()
      .from(findingHandoffs)
      .where(
        and(
          eq(findingHandoffs.projectId, projectId),
          eq(findingHandoffs.findingId, findingId),
          eq(findingHandoffs.isCurrent, true),
        ),
      )
      .limit(1)
      .get();
    return row ? handoffFromRow(row) : null;
  }

  async listCurrentHandoffsForFindingIds(
    projectId: string,
    findingIds: readonly string[],
  ): Promise<FindingHandoff[]> {
    const result: FindingHandoff[] = [];
    for (let offset = 0; offset < findingIds.length; offset += FINDING_QUERY_CHUNK_SIZE) {
      const chunk = findingIds.slice(offset, offset + FINDING_QUERY_CHUNK_SIZE);
      if (chunk.length === 0) continue;
      const rows = await this.db
        .select()
        .from(findingHandoffs)
        .where(
          and(
            eq(findingHandoffs.projectId, projectId),
            eq(findingHandoffs.isCurrent, true),
            inArray(findingHandoffs.findingId, [...chunk]),
          ),
        );
      result.push(...rows.map(handoffFromRow));
    }
    return result;
  }

  async claimHandoff(
    projectId: string,
    handoffId: string,
    input: { claimToken: string; claimedAt: number; claimExpiresAt: number },
  ): Promise<FindingHandoff | null> {
    const rows = await this.db
      .update(findingHandoffs)
      .set({
        status: 'pending',
        lastError: null,
        claimToken: input.claimToken,
        claimExpiresAt: input.claimExpiresAt,
        updatedAt: input.claimedAt,
      })
      .where(
        and(
          eq(findingHandoffs.projectId, projectId),
          eq(findingHandoffs.id, handoffId),
          eq(findingHandoffs.isCurrent, true),
          or(eq(findingHandoffs.status, 'pending'), eq(findingHandoffs.status, 'failed')),
          or(
            isNull(findingHandoffs.claimToken),
            lte(findingHandoffs.claimExpiresAt, input.claimedAt),
          ),
        ),
      )
      .returning();
    return rows[0] ? handoffFromRow(rows[0]) : null;
  }

  async completeHandoff(
    projectId: string,
    handoffId: string,
    input: CompleteFindingHandoffInput,
  ): Promise<FindingWorkItem | null> {
    const handoff = await findHandoffRow(this.db, projectId, handoffId);
    if (
      !handoff ||
      !handoff.isCurrent ||
      handoff.status !== 'pending' ||
      handoff.claimToken !== input.claimToken
    ) {
      return null;
    }
    const current = await this.getPrimaryForFinding(projectId, handoff.findingId);
    if (current && current.id !== handoff.replacesWorkItemId) return null;

    const insertWorkItem = this.db
      .insert(findingWorkItems)
      .values({
        projectId,
        id: input.workItemId,
        handoffId,
        findingId: handoff.findingId,
        provider: handoff.provider,
        destinationJson: input.snapshot.destination,
        externalId: input.snapshot.externalId,
        externalKey: input.snapshot.externalKey,
        url: input.snapshot.url,
        status: input.snapshot.status,
        nativeStatusId: input.snapshot.nativeStatusId,
        nativeStatusName: input.snapshot.nativeStatusName,
        syncStatus: 'synced',
        remoteUpdatedAt: input.snapshot.remoteUpdatedAt,
        lastSyncedAt: input.completedAt,
        lastError: null,
        isPrimary: true,
        createdAt: input.completedAt,
        updatedAt: input.completedAt,
      })
      .returning();
    const completeHandoff = this.db
      .update(findingHandoffs)
      .set({
        status: 'completed',
        workItemId: input.workItemId,
        lastError: null,
        claimToken: null,
        claimExpiresAt: null,
        updatedAt: input.completedAt,
      })
      .where(
        and(
          eq(findingHandoffs.projectId, projectId),
          eq(findingHandoffs.id, handoffId),
          eq(findingHandoffs.isCurrent, true),
          eq(findingHandoffs.status, 'pending'),
          eq(findingHandoffs.claimToken, input.claimToken),
        ),
      )
      .returning();
    try {
      let inserted: WorkItemRow | undefined;
      if (current) {
        const [deactivatedRows, insertedRows, completedRows] = await this.db.batch([
          this.db
            .update(findingWorkItems)
            .set({ isPrimary: false, updatedAt: input.completedAt })
            .where(
              and(
                eq(findingWorkItems.projectId, projectId),
                eq(findingWorkItems.id, current.id),
                eq(findingWorkItems.isPrimary, true),
              ),
            )
            .returning(),
          insertWorkItem,
          completeHandoff,
        ]);
        if (!deactivatedRows[0] || !completedRows[0]) return null;
        inserted = insertedRows[0];
      } else {
        const [insertedRows, completedRows] = await this.db.batch([
          insertWorkItem,
          completeHandoff,
        ]);
        if (!completedRows[0]) return null;
        inserted = insertedRows[0];
      }
      return inserted ? workItemFromRow(inserted) : null;
    } catch (error) {
      const latest = await this.getHandoff(projectId, handoffId);
      if (latest?.status === 'completed' && latest.workItemId) {
        return this.get(projectId, latest.workItemId);
      }
      throw error;
    }
  }

  async failHandoff(
    projectId: string,
    handoffId: string,
    input: { claimToken: string; message: string; failedAt: number },
  ): Promise<FindingHandoff | null> {
    const rows = await this.db
      .update(findingHandoffs)
      .set({
        status: 'failed',
        lastError: input.message,
        claimToken: null,
        claimExpiresAt: null,
        updatedAt: input.failedAt,
      })
      .where(
        and(
          eq(findingHandoffs.projectId, projectId),
          eq(findingHandoffs.id, handoffId),
          eq(findingHandoffs.isCurrent, true),
          eq(findingHandoffs.status, 'pending'),
          eq(findingHandoffs.claimToken, input.claimToken),
        ),
      )
      .returning();
    return rows[0] ? handoffFromRow(rows[0]) : null;
  }

  async abandonHandoff(
    projectId: string,
    handoffId: string,
    input: { abandonedAt: number },
  ): Promise<FindingHandoff | null> {
    const rows = await this.db
      .update(findingHandoffs)
      .set({ isCurrent: false, updatedAt: input.abandonedAt })
      .where(
        and(
          eq(findingHandoffs.projectId, projectId),
          eq(findingHandoffs.id, handoffId),
          eq(findingHandoffs.isCurrent, true),
          eq(findingHandoffs.status, 'failed'),
          isNull(findingHandoffs.claimToken),
        ),
      )
      .returning();
    return rows[0] ? handoffFromRow(rows[0]) : null;
  }

  async get(projectId: string, workItemId: string): Promise<FindingWorkItem | null> {
    const row = await findWorkItemRow(this.db, projectId, workItemId);
    return row ? workItemFromRow(row) : null;
  }

  async getPrimaryForFinding(
    projectId: string,
    findingId: string,
  ): Promise<FindingWorkItem | null> {
    const row = await this.db
      .select()
      .from(findingWorkItems)
      .where(
        and(
          eq(findingWorkItems.projectId, projectId),
          eq(findingWorkItems.findingId, findingId),
          eq(findingWorkItems.isPrimary, true),
        ),
      )
      .limit(1)
      .get();
    return row ? workItemFromRow(row) : null;
  }

  async listPrimaryForFindingIds(
    projectId: string,
    findingIds: readonly string[],
  ): Promise<FindingWorkItem[]> {
    const result: FindingWorkItem[] = [];
    for (let offset = 0; offset < findingIds.length; offset += FINDING_QUERY_CHUNK_SIZE) {
      const chunk = findingIds.slice(offset, offset + FINDING_QUERY_CHUNK_SIZE);
      if (chunk.length === 0) continue;
      const rows = await this.db
        .select()
        .from(findingWorkItems)
        .where(
          and(
            eq(findingWorkItems.projectId, projectId),
            eq(findingWorkItems.isPrimary, true),
            inArray(findingWorkItems.findingId, [...chunk]),
          ),
        );
      result.push(...rows.map(workItemFromRow));
    }
    return result;
  }

  async listForFinding(projectId: string, findingId: string): Promise<FindingWorkItem[]> {
    const rows = await this.db
      .select()
      .from(findingWorkItems)
      .where(
        and(eq(findingWorkItems.projectId, projectId), eq(findingWorkItems.findingId, findingId)),
      )
      .orderBy(desc(findingWorkItems.createdAt));
    return rows.map(workItemFromRow);
  }

  async listSyncable(
    projectId: string,
    options: { limit?: number } = {},
  ): Promise<FindingWorkItem[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
    const rows = await this.db
      .select()
      .from(findingWorkItems)
      .where(
        and(
          eq(findingWorkItems.projectId, projectId),
          eq(findingWorkItems.isPrimary, true),
          isNotNull(findingWorkItems.externalId),
        ),
      )
      .orderBy(asc(findingWorkItems.lastSyncedAt), asc(findingWorkItems.createdAt))
      .limit(limit);
    return rows.map(workItemFromRow);
  }

  async updateSnapshot(
    projectId: string,
    workItemId: string,
    input: UpdateFindingWorkItemSnapshotInput,
  ): Promise<FindingWorkItem | null> {
    const current = await findWorkItemRow(this.db, projectId, workItemId);
    if (!current || !current.isPrimary) return null;
    if (
      current.remoteUpdatedAt !== null &&
      input.snapshot.remoteUpdatedAt !== null &&
      input.snapshot.remoteUpdatedAt < current.remoteUpdatedAt
    ) {
      return workItemFromRow(current);
    }
    const rows = await this.db
      .update(findingWorkItems)
      .set({
        destinationJson: input.snapshot.destination,
        externalId: input.snapshot.externalId,
        externalKey: input.snapshot.externalKey,
        url: input.snapshot.url,
        status: input.snapshot.status,
        nativeStatusId: input.snapshot.nativeStatusId,
        nativeStatusName: input.snapshot.nativeStatusName,
        syncStatus: 'synced',
        remoteUpdatedAt: input.snapshot.remoteUpdatedAt,
        lastSyncedAt: input.syncedAt,
        lastError: null,
        updatedAt: input.syncedAt,
      })
      .where(
        and(
          eq(findingWorkItems.projectId, projectId),
          eq(findingWorkItems.id, workItemId),
          eq(findingWorkItems.isPrimary, true),
          lte(findingWorkItems.updatedAt, input.syncedAt),
          ...(input.snapshot.remoteUpdatedAt !== null
            ? [
                or(
                  isNull(findingWorkItems.remoteUpdatedAt),
                  lte(findingWorkItems.remoteUpdatedAt, input.snapshot.remoteUpdatedAt),
                )!,
              ]
            : []),
        ),
      )
      .returning();
    if (rows[0]) return workItemFromRow(rows[0]);
    const latest = await findWorkItemRow(this.db, projectId, workItemId);
    if (
      latest?.isPrimary &&
      latest.remoteUpdatedAt !== null &&
      input.snapshot.remoteUpdatedAt !== null &&
      latest.remoteUpdatedAt > input.snapshot.remoteUpdatedAt
    ) {
      return workItemFromRow(latest);
    }
    return null;
  }

  async markSyncError(
    projectId: string,
    workItemId: string,
    input: { message: string; failedAt: number },
  ): Promise<FindingWorkItem | null> {
    const rows = await this.db
      .update(findingWorkItems)
      .set({ syncStatus: 'error', lastError: input.message, updatedAt: input.failedAt })
      .where(
        and(
          eq(findingWorkItems.projectId, projectId),
          eq(findingWorkItems.id, workItemId),
          eq(findingWorkItems.isPrimary, true),
        ),
      )
      .returning();
    return rows[0] ? workItemFromRow(rows[0]) : null;
  }
}

function handoffRow(
  projectId: string,
  input: CreateFindingHandoffInput,
): typeof findingHandoffs.$inferInsert {
  return {
    projectId,
    id: input.id,
    findingId: input.findingId,
    provider: input.provider,
    destinationJson: input.destination,
    status: 'pending',
    workItemId: null,
    replacesWorkItemId: input.replacesWorkItemId,
    lastError: null,
    claimToken: null,
    claimExpiresAt: null,
    isCurrent: true,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  };
}

async function findHandoffRow(
  db: FindingsDb,
  projectId: string,
  handoffId: string,
): Promise<HandoffRow | null> {
  return (
    (await db
      .select()
      .from(findingHandoffs)
      .where(and(eq(findingHandoffs.projectId, projectId), eq(findingHandoffs.id, handoffId)))
      .limit(1)
      .get()) ?? null
  );
}

async function findWorkItemRow(
  db: FindingsDb,
  projectId: string,
  workItemId: string,
): Promise<WorkItemRow | null> {
  return (
    (await db
      .select()
      .from(findingWorkItems)
      .where(and(eq(findingWorkItems.projectId, projectId), eq(findingWorkItems.id, workItemId)))
      .limit(1)
      .get()) ?? null
  );
}

function handoffFromRow(row: HandoffRow): FindingHandoff {
  const { projectId: _projectId, destinationJson, ...handoff } = row;
  return { ...handoff, destination: destinationJson };
}

function workItemFromRow(row: WorkItemRow): FindingWorkItem {
  const { projectId: _projectId, destinationJson, ...workItem } = row;
  return { ...workItem, destination: destinationJson };
}
