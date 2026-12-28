import type { FindingsDb } from '../db/scopes.js';
import { and, desc, eq, sql } from 'drizzle-orm';
import type {
  CheckBackfillProgress,
  CheckBackfillRecord,
  CheckBackfillStore,
  ListCheckBackfillsOptions,
  UpsertCheckBackfillInput,
} from '@provon/checks/rules/backfills';
import { checkBackfills } from '../schema/index.js';

type CheckBackfillRow = typeof checkBackfills.$inferSelect;

const MAX_ERROR_LENGTH = 2_000;
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 100;

/** Drizzle/libSQL persistence for check-rule backfill progress. */
export class DrizzleCheckBackfillStore implements CheckBackfillStore {
  constructor(private readonly db: FindingsDb) {}

  async upsertBackfill(
    projectId: string,
    input: UpsertCheckBackfillInput,
  ): Promise<CheckBackfillRecord> {
    const row = {
      projectId,
      id: input.id,
      ruleId: input.ruleId,
      startMs: input.startMs,
      endMs: input.endMs,
      maxConversations: input.maxConversations,
      status: 'queued' as const,
      scannedConversations: 0,
      runsCreated: 0,
      page: 0,
      createdAt: input.createdAt,
      startedAt: null,
      finishedAt: null,
      errorMessage: null,
    } satisfies typeof checkBackfills.$inferInsert;
    const inserted = await this.db
      .insert(checkBackfills)
      .values(row)
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) return backfillFromRow(inserted[0]);
    const existing = await this.db
      .select()
      .from(checkBackfills)
      .where(and(eq(checkBackfills.projectId, projectId), eq(checkBackfills.id, input.id)))
      .limit(1)
      .get();
    if (!existing) throw new Error(`Analysis backfill was not persisted: ${input.id}`);
    return backfillFromRow(existing);
  }

  async advanceBackfill(
    projectId: string,
    backfillId: string,
    progress: CheckBackfillProgress,
  ): Promise<CheckBackfillRecord | null> {
    const rows = await this.db
      .update(checkBackfills)
      .set({
        status: 'running',
        scannedConversations: progress.scannedConversations,
        runsCreated: progress.runsCreated,
        page: progress.page,
        startedAt: sql`COALESCE(${checkBackfills.startedAt}, ${Date.now()})`,
      } as unknown as Partial<typeof checkBackfills.$inferInsert>)
      .where(and(eq(checkBackfills.projectId, projectId), eq(checkBackfills.id, backfillId)))
      .returning();
    return rows[0] ? backfillFromRow(rows[0]) : null;
  }

  async completeBackfill(
    projectId: string,
    backfillId: string,
    progress: CheckBackfillProgress,
    finishedAt: number,
  ): Promise<CheckBackfillRecord | null> {
    const rows = await this.db
      .update(checkBackfills)
      .set({
        status: 'completed',
        scannedConversations: progress.scannedConversations,
        runsCreated: progress.runsCreated,
        page: progress.page,
        finishedAt,
      })
      .where(and(eq(checkBackfills.projectId, projectId), eq(checkBackfills.id, backfillId)))
      .returning();
    return rows[0] ? backfillFromRow(rows[0]) : null;
  }

  async failBackfill(
    projectId: string,
    backfillId: string,
    errorMessage: string,
    finishedAt: number,
  ): Promise<CheckBackfillRecord | null> {
    const rows = await this.db
      .update(checkBackfills)
      .set({
        status: 'failed',
        errorMessage: errorMessage.slice(0, MAX_ERROR_LENGTH),
        finishedAt,
      })
      .where(and(eq(checkBackfills.projectId, projectId), eq(checkBackfills.id, backfillId)))
      .returning();
    return rows[0] ? backfillFromRow(rows[0]) : null;
  }

  async listBackfills(
    projectId: string,
    options: ListCheckBackfillsOptions = {},
  ): Promise<CheckBackfillRecord[]> {
    const limit = Math.max(1, Math.min(options.limit ?? DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT));
    const clauses = [eq(checkBackfills.projectId, projectId)];
    if (options.ruleId) clauses.push(eq(checkBackfills.ruleId, options.ruleId));
    const rows = await this.db
      .select()
      .from(checkBackfills)
      .where(and(...clauses))
      .orderBy(desc(checkBackfills.createdAt), desc(checkBackfills.id))
      .limit(limit);
    return rows.map((row) => backfillFromRow(row));
  }
}

function backfillFromRow(row: CheckBackfillRow): CheckBackfillRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    ruleId: row.ruleId,
    startMs: row.startMs,
    endMs: row.endMs,
    maxConversations: row.maxConversations,
    status: row.status,
    scannedConversations: row.scannedConversations,
    runsCreated: row.runsCreated,
    page: row.page,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    errorMessage: row.errorMessage,
  };
}
