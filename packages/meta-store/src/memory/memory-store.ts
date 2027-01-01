import { and, desc, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import type {
  MemoryFingerprintScope,
  MemoryListFilter,
  MemoryRecord,
  MemoryStatusScope,
  MemoryStore,
} from '@provon/memory';
import type { MemoryDb } from '../db/scopes.js';
import { memories, memoryRowToRecord, recordToMemoryRow } from '../schema/memory.js';

/**
 * Driver-neutral Drizzle adapter for the memory port. The same implementation
 * runs on Node libSQL and Cloudflare D1 (sqlite-core query builder only).
 */
export class DrizzleMemoryStore implements MemoryStore {
  constructor(private readonly db: MemoryDb) {}

  async insertMemory(record: MemoryRecord): Promise<MemoryRecord> {
    await this.db.insert(memories).values(recordToMemoryRow(record));
    return record;
  }

  async getMemory(orgId: string, memoryId: string): Promise<MemoryRecord | null> {
    const row = await this.db
      .select()
      .from(memories)
      .where(and(eq(memories.orgId, orgId), eq(memories.id, memoryId)))
      .limit(1)
      .get();
    return row ? memoryRowToRecord(row) : null;
  }

  async findByFingerprint(
    orgId: string,
    fingerprint: string,
    scope: MemoryFingerprintScope,
  ): Promise<MemoryRecord | null> {
    const conditions: SQL[] = [eq(memories.orgId, orgId), eq(memories.fingerprint, fingerprint)];
    conditions.push(eq(memories.visibility, scope.visibility));
    if (scope.visibility === 'project') {
      conditions.push(
        scope.projectId ? eq(memories.projectId, scope.projectId) : isNull(memories.projectId),
      );
    }
    const row = await this.db
      .select()
      .from(memories)
      .where(and(...conditions))
      .limit(1)
      .get();
    return row ? memoryRowToRecord(row) : null;
  }

  async listMemories(orgId: string, filter: MemoryListFilter = {}): Promise<MemoryRecord[]> {
    const conditions: SQL[] = [eq(memories.orgId, orgId)];
    pushStatusCondition(conditions, filter.status);
    if (filter.projectId !== undefined) {
      conditions.push(consumptionScopeCondition(filter.projectId));
    }
    if (filter.query?.trim()) {
      conditions.push(memoryTextCondition(filter.query.trim().slice(0, 200)));
    }
    const limit = clamp(filter.limit ?? 100, 1, 500);
    const offset = Math.max(0, filter.offset ?? 0);
    const rows = await this.db
      .select()
      .from(memories)
      .where(and(...conditions))
      .orderBy(
        ...(filter.pinnedFirst ? [desc(memories.pinned)] : []),
        desc(memories.updatedAt),
        desc(memories.id),
      )
      .limit(limit)
      .offset(offset);
    return rows.map(memoryRowToRecord);
  }

  async updateMemory(
    orgId: string,
    memoryId: string,
    patch: Parameters<MemoryStore['updateMemory']>[2],
  ): Promise<MemoryRecord | null> {
    const set: Record<string, unknown> = { updatedAt: patch.updatedAt };
    if (patch.status !== undefined) set['status'] = patch.status;
    if (patch.visibility !== undefined) set['visibility'] = patch.visibility;
    if (patch.projectId !== undefined) set['projectId'] = patch.projectId;
    if (patch.pinned !== undefined) set['pinned'] = patch.pinned;
    if (patch.content !== undefined) set['content'] = patch.content;
    if (patch.topics !== undefined) set['topicsJson'] = patch.topics;
    if (patch.citations !== undefined) set['citationsJson'] = patch.citations;
    if (patch.fingerprint !== undefined) set['fingerprint'] = patch.fingerprint;

    const result = await this.db
      .update(memories)
      .set(set)
      .where(and(eq(memories.orgId, orgId), eq(memories.id, memoryId)));
    if (affectedRowCount(result) === 0) return null;
    return this.getMemory(orgId, memoryId);
  }

  async deleteMemory(orgId: string, memoryId: string): Promise<boolean> {
    const result = await this.db
      .delete(memories)
      .where(and(eq(memories.orgId, orgId), eq(memories.id, memoryId)));
    return affectedRowCount(result) > 0;
  }
}

/** Organization-visible memories plus the consuming project's isolated rows. */
function consumptionScopeCondition(projectId: string) {
  return or(
    eq(memories.visibility, 'org'),
    and(eq(memories.visibility, 'project'), eq(memories.projectId, projectId)),
  )!;
}

/**
 * Case-insensitive-ish substring match over content/topics. LIKE
 * metacharacters in the term are escaped with `!` so `%`/`_`/`!` are treated
 * as literals rather than wildcards.
 */
function memoryTextCondition(term: string) {
  const escaped = term.replace(/[!%_]/g, (char) => `!${char}`);
  const pattern = `%${escaped}%`;
  return or(
    sql`${memories.content} like ${pattern} escape '!'`,
    sql`${memories.topicsJson} like ${pattern} escape '!'`,
  )!;
}

/**
 * Restrict a query to one lifecycle scope. `all` adds no predicate; an omitted
 * scope defaults to `active` so agent reads never surface archived rows.
 */
function pushStatusCondition(conditions: SQL[], scope: MemoryStatusScope | undefined): void {
  if (scope === 'all') return;
  conditions.push(eq(memories.status, scope ?? 'active'));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function affectedRowCount(result: unknown): number {
  if (!result || typeof result !== 'object') return 0;
  const record = result as { rowsAffected?: number; meta?: { changes?: number } };
  if (typeof record.rowsAffected === 'number') return record.rowsAffected;
  if (typeof record.meta?.changes === 'number') return record.meta.changes;
  return 0;
}
