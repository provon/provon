import { eq, sql } from 'drizzle-orm';
import type { McpDb } from '../db/scopes.js';
import { mcpRevisions } from '../schema/mcp.js';
import { mapMcpRevisions, type McpRevisionsRecord } from './records.js';

export type McpVersionDomain = 'policy' | 'catalog';

/**
 * The query API for plain reads. Writes go through `db.batch()` instead, so
 * this handle intentionally omits `batch` (and transactional execution).
 */
export type McpQueryable = Omit<McpDb, 'batch'>;

/**
 * Read the current version counters for a project, defaulting to (1, 1) when
 * no row has been created yet. Never creates a row on read.
 */
export async function readMcpRevisions(
  db: McpQueryable,
  projectId: string,
): Promise<McpRevisionsRecord> {
  const row = await db
    .select()
    .from(mcpRevisions)
    .where(eq(mcpRevisions.projectId, projectId))
    .limit(1)
    .then((rows) => rows[0]);
  if (!row) {
    return {
      projectId,
      organizationId: '',
      policyVersion: 1,
      catalogVersion: 1,
      updatedAt: 0,
    };
  }
  return mapMcpRevisions(row);
}

/**
 * Build the atomic "bump one version counter" upsert as a prepared statement,
 * without executing or reading it back. Callers place this statement as the
 * **first** item of a `db.batch()`; any subsequent statement in the same batch
 * can then snapshot the freshly-bumped counter through
 * {@link mcpVersionExpression}. This keeps multi-statement writes atomic on
 * **both** libSQL (Node) and D1 (Workers): D1 rejects raw `BEGIN/COMMIT`
 * transactions but executes `db.batch()` statements atomically in order.
 */
export function buildBumpMcpVersionStatement(input: {
  db: McpDb;
  projectId: string;
  organizationId: string;
  domain: McpVersionDomain;
  now: number;
}) {
  const isPolicy = input.domain === 'policy';
  return input.db
    .insert(mcpRevisions)
    .values({
      projectId: input.projectId,
      orgId: input.organizationId,
      policyVersion: isPolicy ? 2 : 1,
      catalogVersion: isPolicy ? 1 : 2,
      updatedAt: input.now,
    })
    .onConflictDoUpdate({
      target: mcpRevisions.projectId,
      set: isPolicy
        ? { policyVersion: sql`${mcpRevisions.policyVersion} + 1`, updatedAt: input.now }
        : { catalogVersion: sql`${mcpRevisions.catalogVersion} + 1`, updatedAt: input.now },
    });
}

/**
 * SQL expression that reads the current value of one project's version counter.
 * Used inside a later batch statement so a child row can snapshot the counter a
 * preceding bump statement just produced — no read-back round-trip required.
 */
export function mcpVersionExpression(
  projectId: string,
  domain: McpVersionDomain,
): ReturnType<typeof sql> {
  const column =
    domain === 'policy' ? sql`${mcpRevisions.policyVersion}` : sql`${mcpRevisions.catalogVersion}`;
  return sql`(SELECT ${column} FROM ${mcpRevisions} WHERE ${eq(mcpRevisions.projectId, projectId)})`;
}
