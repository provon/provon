import { and, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type {
  MemoryRecord,
  MemoryStatusScope,
  MemoryStore,
  MemoryListFilter,
  MemorySearchFilter,
} from '@provon/memory';
import type { MemoryDb } from '../db/scopes.js';
import { memories, memoryTombstones } from '../schema/memory.js';

type MemoryRow = typeof memories.$inferSelect;

/**
 * Driver-neutral Drizzle adapter for the memory port. The same implementation
 * runs on Node libSQL and Cloudflare D1 (sqlite-core query builder only).
 */
export class DrizzleMemoryStore implements MemoryStore {
  constructor(private readonly db: MemoryDb) {}

  async ensureProject(_projectId: string): Promise<void> {
    // Project existence is enforced by the foreign key and by authenticated
    // request resolution before the store is reached.
  }

  async insertMemory(record: MemoryRecord): Promise<MemoryRecord> {
    await this.db.insert(memories).values(recordToRow(record));
    return record;
  }

  async getMemory(projectId: string, memoryId: string): Promise<MemoryRecord | null> {
    const row = await this.db
      .select()
      .from(memories)
      .where(and(eq(memories.projectId, projectId), eq(memories.id, memoryId)))
      .limit(1)
      .get();
    return row ? rowToRecord(row) : null;
  }

  async findByFingerprint(projectId: string, fingerprint: string): Promise<MemoryRecord | null> {
    // Fingerprint is the unique natural key, so at most one row matches.
    const row = await this.db
      .select()
      .from(memories)
      .where(and(eq(memories.projectId, projectId), eq(memories.fingerprint, fingerprint)))
      .limit(1)
      .get();
    return row ? rowToRecord(row) : null;
  }

  async listMemories(projectId: string, filter: MemoryListFilter = {}): Promise<MemoryRecord[]> {
    const conditions = [eq(memories.projectId, projectId)];
    if (filter.kind) conditions.push(eq(memories.kind, filter.kind));
    pushStatusCondition(conditions, filter.status);
    if (filter.query?.trim()) {
      conditions.push(memoryTextCondition(filter.query.trim()));
    }
    const limit = clamp(filter.limit ?? 100, 1, 500);
    const offset = Math.max(0, filter.offset ?? 0);
    const rows = await this.db
      .select()
      .from(memories)
      .where(and(...conditions))
      .orderBy(desc(memories.updatedAt))
      .limit(limit)
      .offset(offset);
    return rows.map(rowToRecord);
  }

  async searchMemories(projectId: string, filter: MemorySearchFilter): Promise<MemoryRecord[]> {
    const limit = clamp(filter.limit ?? 20, 1, 100);
    const conditions = [eq(memories.projectId, projectId)];
    if (filter.kind) conditions.push(eq(memories.kind, filter.kind));
    // Agent retrieval is active-only unless the caller explicitly asks for all.
    pushStatusCondition(conditions, filter.status ?? 'active');
    const term = filter.query?.trim();
    if (term) conditions.push(memoryTextCondition(term.slice(0, 200)));

    const order =
      filter.sort === 'confidence'
        ? [desc(memories.confidence), desc(memories.updatedAt)]
        : filter.sort === 'recent'
          ? [desc(memories.updatedAt)]
          : term
            ? [desc(memories.confidence), desc(memories.updatedAt)]
            : [desc(memories.updatedAt)];

    const rows = await this.db
      .select()
      .from(memories)
      .where(and(...conditions))
      .orderBy(...order)
      .limit(limit);
    return rows.map(rowToRecord);
  }

  async updateMemory(
    projectId: string,
    memoryId: string,
    patch: Parameters<MemoryStore['updateMemory']>[2],
  ): Promise<MemoryRecord | null> {
    const set: Record<string, unknown> = { updatedAt: patch.updatedAt };
    if (patch.kind !== undefined) set['kind'] = patch.kind;
    if (patch.status !== undefined) set['status'] = patch.status;
    if (patch.content !== undefined) set['content'] = patch.content;
    if (patch.title !== undefined) set['title'] = patch.title;
    if (patch.topics !== undefined) set['topicsJson'] = patch.topics;
    if (patch.citations !== undefined) set['citationsJson'] = patch.citations;
    if (patch.confidence !== undefined) set['confidence'] = patch.confidence;
    if (patch.fingerprint !== undefined) set['fingerprint'] = patch.fingerprint;
    set['revision'] = sql`revision + 1`;

    const result = await this.db
      .update(memories)
      .set(set)
      .where(and(eq(memories.projectId, projectId), eq(memories.id, memoryId)));
    if (affectedRowCount(result) === 0) return null;
    return this.getMemory(projectId, memoryId);
  }

  async deleteMemory(projectId: string, memoryId: string): Promise<boolean> {
    const existing = await this.db
      .select({ fingerprint: memories.fingerprint })
      .from(memories)
      .where(and(eq(memories.projectId, projectId), eq(memories.id, memoryId)))
      .limit(1)
      .get();
    if (!existing) return false;

    // Durable "never revive" marker first. The insert is idempotent on the
    // (project, fingerprint) primary key so retries and repeated deletes converge.
    await this.db
      .insert(memoryTombstones)
      .values({
        projectId,
        fingerprint: existing.fingerprint,
        memoryId,
        deletedAt: Date.now(),
      })
      .onConflictDoNothing();

    const result = await this.db
      .delete(memories)
      .where(and(eq(memories.projectId, projectId), eq(memories.id, memoryId)));
    return affectedRowCount(result) > 0;
  }

  async findTombstonedFingerprints(
    projectId: string,
    fingerprints: readonly string[],
  ): Promise<string[]> {
    if (fingerprints.length === 0) return [];
    const rows = await this.db
      .select({ fingerprint: memoryTombstones.fingerprint })
      .from(memoryTombstones)
      .where(
        and(
          eq(memoryTombstones.projectId, projectId),
          inArray(memoryTombstones.fingerprint, [...fingerprints]),
        ),
      );
    return rows.map((row) => row.fingerprint);
  }
}

/**
 * Case-insensitive-ish substring match over title/content/topics. LIKE
 * metacharacters in the user term are escaped with `!` so `%`/`_`/`!` are
 * treated as literals rather than wildcards.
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

function recordToRow(record: MemoryRecord): typeof memories.$inferInsert {
  return {
    projectId: record.projectId,
    id: record.id,
    ruleId: record.ruleId,
    kind: record.kind,
    status: record.status,
    title: record.title ?? null,
    content: record.content,
    topicsJson: record.topics,
    confidence: record.confidence,
    fingerprint: record.fingerprint,
    citationsJson: record.citations,
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function rowToRecord(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    ruleId: row.ruleId,
    kind: row.kind,
    status: row.status,
    ...(row.title ? { title: row.title } : {}),
    content: row.content,
    topics: row.topicsJson ?? [],
    confidence: row.confidence,
    fingerprint: row.fingerprint,
    citations: row.citationsJson ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    revision: row.revision,
  };
}

/**
 * Restrict a query to one lifecycle scope. `all` adds no predicate; an omitted
 * scope defaults to `active` so agent reads never surface invalidated rows.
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
