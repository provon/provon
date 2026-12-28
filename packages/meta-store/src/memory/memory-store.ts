import { and, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import type {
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

  async getMemory(projectId: string, memoryId: string): Promise<MemoryRecord | null> {
    const row = await this.db
      .select()
      .from(memories)
      .where(and(eq(memories.projectId, projectId), eq(memories.id, memoryId)))
      .limit(1)
      .get();
    return row ? memoryRowToRecord(row) : null;
  }

  async findByFingerprint(projectId: string, fingerprint: string): Promise<MemoryRecord | null> {
    // Fingerprint is the unique natural key, so at most one row matches.
    const row = await this.db
      .select()
      .from(memories)
      .where(and(eq(memories.projectId, projectId), eq(memories.fingerprint, fingerprint)))
      .limit(1)
      .get();
    return row ? memoryRowToRecord(row) : null;
  }

  async listMemories(projectId: string, filter: MemoryListFilter = {}): Promise<MemoryRecord[]> {
    const conditions: SQL[] = [eq(memories.projectId, projectId)];
    if (filter.kind) conditions.push(eq(memories.kind, filter.kind));
    pushStatusCondition(conditions, filter.status);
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
    projectId: string,
    memoryId: string,
    patch: Parameters<MemoryStore['updateMemory']>[2],
  ): Promise<MemoryRecord | null> {
    const set: Record<string, unknown> = { updatedAt: patch.updatedAt };
    if (patch.kind !== undefined) set['kind'] = patch.kind;
    if (patch.status !== undefined) set['status'] = patch.status;
    if (patch.pinned !== undefined) set['pinned'] = patch.pinned;
    if (patch.content !== undefined) set['content'] = patch.content;
    if (patch.title !== undefined) set['title'] = patch.title;
    if (patch.topics !== undefined) set['topicsJson'] = patch.topics;
    if (patch.citations !== undefined) set['citationsJson'] = patch.citations;
    if (patch.fingerprint !== undefined) set['fingerprint'] = patch.fingerprint;

    const result = await this.db
      .update(memories)
      .set(set)
      .where(and(eq(memories.projectId, projectId), eq(memories.id, memoryId)));
    if (affectedRowCount(result) === 0) return null;
    return this.getMemory(projectId, memoryId);
  }

  async deleteMemory(projectId: string, memoryId: string): Promise<boolean> {
    const result = await this.db
      .delete(memories)
      .where(and(eq(memories.projectId, projectId), eq(memories.id, memoryId)));
    return affectedRowCount(result) > 0;
  }
}

/**
 * Case-insensitive-ish substring match over title/content/topics. LIKE
 * metacharacters in the term are escaped with `!` so `%`/`_`/`!` are treated
 * as literals rather than wildcards.
 */
function memoryTextCondition(term: string) {
  const escaped = term.replace(/[!%_]/g, (char) => `!${char}`);
  const pattern = `%${escaped}%`;
  return or(
    sql`${memories.content} like ${pattern} escape '!'`,
    sql`${memories.title} like ${pattern} escape '!'`,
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
