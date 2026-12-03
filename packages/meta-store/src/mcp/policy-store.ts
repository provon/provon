import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { createMcpAccessPolicyId } from '@provon/mcp/policies';
import type { McpDb } from '../db/scopes.js';
import type { McpPolicyAction, McpPolicyEffect, McpPrincipalKind } from '../schema/mcp.js';
import { mcpAccessPolicies } from '../schema/mcp.js';
import {
  mapMcpAccessPolicy,
  type McpAccessPolicyRecord,
  type McpRevisionsRecord,
} from './records.js';
import {
  buildBumpMcpVersionStatement,
  readMcpRevisions,
  type McpQueryable,
} from './version-counters.js';

export interface CreateMcpAccessPolicyInput {
  organizationId: string;
  projectId: string;
  effect: McpPolicyEffect;
  priority?: number;
  principalKind: McpPrincipalKind;
  principalRef: string;
  /** null (or undefined) = all servers; otherwise an explicit allow/deny scope. */
  serverIds?: string[] | null;
  /** null (or undefined) = all tools; otherwise an explicit allow/deny scope. */
  toolNames?: string[] | null;
  actions?: McpPolicyAction[];
  createdBy?: string | null;
}

export interface DrizzleMcpPolicyStoreOptions {
  db: McpDb;
  now?: () => number;
}

export class DrizzleMcpPolicyStore {
  private readonly now: () => number;

  constructor(
    private readonly db: McpDb,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  /**
   * List active policies for a project, highest priority (smallest number)
   * first, ties broken by creation order.
   */
  async listPolicies(input: {
    organizationId: string;
    projectId: string;
    principalKind?: McpPrincipalKind;
    principalRef?: string;
  }): Promise<McpAccessPolicyRecord[]> {
    const predicates = [
      eq(mcpAccessPolicies.orgId, input.organizationId),
      eq(mcpAccessPolicies.projectId, input.projectId),
      isNull(mcpAccessPolicies.deletedAt),
    ];
    if (input.principalKind !== undefined) {
      predicates.push(eq(mcpAccessPolicies.principalKind, input.principalKind));
    }
    if (input.principalRef !== undefined) {
      predicates.push(eq(mcpAccessPolicies.principalRef, input.principalRef));
    }
    const rows = await this.db
      .select()
      .from(mcpAccessPolicies)
      .where(and(...predicates))
      .orderBy(
        asc(mcpAccessPolicies.priority),
        asc(mcpAccessPolicies.createdAt),
        asc(mcpAccessPolicies.id),
      );
    return rows.map(mapMcpAccessPolicy);
  }

  async createPolicy(input: CreateMcpAccessPolicyInput): Promise<McpAccessPolicyRecord> {
    const now = this.now();
    const id = createMcpAccessPolicyId();
    // Atomic on both libSQL and D1: the policy row and the policy-version bump
    // run in one `db.batch()` (D1's native atomic batch; libSQL batches too).
    await this.db.batch([
      buildBumpMcpVersionStatement({
        db: this.db,
        projectId: input.projectId,
        organizationId: input.organizationId,
        domain: 'policy',
        now,
      }),
      this.db.insert(mcpAccessPolicies).values({
        id,
        orgId: input.organizationId,
        projectId: input.projectId,
        effect: input.effect,
        priority: input.priority ?? 0,
        principalKind: input.principalKind,
        principalRef: input.principalRef.trim(),
        scopeServerIdsJson: input.serverIds ?? null,
        scopeToolNamesJson: input.toolNames ?? null,
        actionsJson: input.actions ?? [],
        createdBy: input.createdBy ?? null,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    return this.getPolicy(input.organizationId, input.projectId, id);
  }

  async deletePolicy(input: {
    organizationId: string;
    projectId: string;
    policyId: string;
  }): Promise<void> {
    const now = this.now();
    // Precondition read is not part of the atomic write set; it only produces a
    // friendly not-found. The bump and soft-delete are one atomic batch.
    await this.assertPolicyOn(this.db, input.organizationId, input.projectId, input.policyId);
    await this.db.batch([
      buildBumpMcpVersionStatement({
        db: this.db,
        projectId: input.projectId,
        organizationId: input.organizationId,
        domain: 'policy',
        now,
      }),
      this.db
        .update(mcpAccessPolicies)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(mcpAccessPolicies.id, input.policyId),
            eq(mcpAccessPolicies.orgId, input.organizationId),
            eq(mcpAccessPolicies.projectId, input.projectId),
            isNull(mcpAccessPolicies.deletedAt),
          ),
        ),
    ]);
  }

  async getRevisions(projectId: string): Promise<McpRevisionsRecord> {
    return readMcpRevisions(this.db, projectId);
  }

  async getPolicyVersion(projectId: string): Promise<number> {
    const versions = await readMcpRevisions(this.db, projectId);
    return versions.policyVersion;
  }

  private async getPolicy(
    organizationId: string,
    projectId: string,
    policyId: string,
  ): Promise<McpAccessPolicyRecord> {
    return mapMcpAccessPolicy(
      await this.assertPolicyOn(this.db, organizationId, projectId, policyId),
    );
  }

  private async assertPolicyOn(
    db: McpQueryable,
    organizationId: string,
    projectId: string,
    policyId: string,
  ): Promise<typeof mcpAccessPolicies.$inferSelect> {
    const row = await db
      .select()
      .from(mcpAccessPolicies)
      .where(
        and(
          eq(mcpAccessPolicies.id, policyId),
          eq(mcpAccessPolicies.orgId, organizationId),
          eq(mcpAccessPolicies.projectId, projectId),
          isNull(mcpAccessPolicies.deletedAt),
        ),
      )
      .orderBy(desc(mcpAccessPolicies.createdAt))
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new Error('MCP access policy was not found');
    return row;
  }
}

export function createDrizzleMcpPolicyStore(
  options: DrizzleMcpPolicyStoreOptions,
): DrizzleMcpPolicyStore {
  return new DrizzleMcpPolicyStore(options.db, options.now);
}
