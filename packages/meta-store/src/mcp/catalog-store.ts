import { and, asc, eq, isNull } from 'drizzle-orm';
import { createMcpToolId } from '@provon/mcp/tools';
import type { McpDb } from '../db/scopes.js';
import type { McpPublishState } from '../schema/mcp.js';
import { mcpTools } from '../schema/mcp.js';
import { mapMcpTool, type McpToolRecord } from './records.js';
import {
  buildBumpMcpVersionStatement,
  mcpVersionExpression,
  readMcpRevisions,
  type McpQueryable,
} from './version-counters.js';

export interface UpsertMcpToolInput {
  organizationId: string;
  projectId: string;
  serverId: string;
  normalizedToolName: string;
  title: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  /** HTTP method for OpenAPI-federated tools; omit for MCP-native tools. */
  httpMethod?: string | null;
  /** HTTP path template for OpenAPI-federated tools; omit for MCP-native. */
  httpPath?: string | null;
  publishState?: McpPublishState;
  lastSyncedAt?: number | null;
}

export interface ListMcpToolsInput {
  organizationId: string;
  projectId: string;
  serverId?: string;
  publishState?: McpPublishState;
}

export interface DrizzleMcpCatalogStoreOptions {
  db: McpDb;
  now?: () => number;
}

export class DrizzleMcpCatalogStore {
  private readonly now: () => number;

  constructor(
    private readonly db: McpDb,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  async listTools(input: ListMcpToolsInput): Promise<McpToolRecord[]> {
    const predicates = [
      eq(mcpTools.orgId, input.organizationId),
      eq(mcpTools.projectId, input.projectId),
      isNull(mcpTools.deletedAt),
    ];
    if (input.serverId !== undefined) {
      predicates.push(eq(mcpTools.serverId, input.serverId));
    }
    if (input.publishState !== undefined) {
      predicates.push(eq(mcpTools.publishState, input.publishState));
    }
    const rows = await this.db
      .select()
      .from(mcpTools)
      .where(and(...predicates))
      .orderBy(asc(mcpTools.normalizedToolName), asc(mcpTools.id));
    return rows.map(mapMcpTool);
  }

  async getToolByName(input: {
    organizationId: string;
    projectId: string;
    normalizedToolName: string;
  }): Promise<McpToolRecord | null> {
    const normalizedToolName = input.normalizedToolName.trim();
    if (!normalizedToolName) return null;
    const row = await this.db
      .select()
      .from(mcpTools)
      .where(
        and(
          eq(mcpTools.orgId, input.organizationId),
          eq(mcpTools.projectId, input.projectId),
          eq(mcpTools.normalizedToolName, normalizedToolName),
          isNull(mcpTools.deletedAt),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
    return row ? mapMcpTool(row) : null;
  }

  async getTool(input: {
    organizationId: string;
    projectId: string;
    toolId: string;
  }): Promise<McpToolRecord> {
    return mapMcpTool(await this.assertTool(input.organizationId, input.projectId, input.toolId));
  }

  /**
   * Insert or update a catalog tool by its project-wide normalized name. The catalog
   * version counter is bumped atomically with the tool row via `db.batch()` so
   * the tool row and the version snapshot never diverge — this works on both
   * libSQL (Node) and D1 (Workers, which reject raw BEGIN/COMMIT).
   */
  async upsertTool(input: UpsertMcpToolInput): Promise<McpToolRecord> {
    const now = this.now();
    const normalizedName = input.normalizedToolName.trim();
    if (!normalizedName) throw new Error('MCP tool name must not be empty');

    // Pre-read the existing row outside the atomic write set; the decision to
    // update vs insert depends on it, and the write set is deterministic once
    // that is known.
    const existing = await this.findActiveTool(this.db, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      normalizedToolName: normalizedName,
    });

    if (existing && existing.serverId !== input.serverId) {
      throw new Error(
        `MCP tool name '${normalizedName}' is already owned by another server in this project`,
      );
    }

    const bump = buildBumpMcpVersionStatement({
      db: this.db,
      projectId: input.projectId,
      organizationId: input.organizationId,
      domain: 'catalog',
      now,
    });
    // Snapshot the just-bumped counter (first statement in the batch) directly
    // onto the child row — no read-back round-trip.
    const catalogVersion = mcpVersionExpression(input.projectId, 'catalog');

    if (existing) {
      await this.db.batch([
        bump,
        this.db
          .update(mcpTools)
          .set({
            title: input.title.trim(),
            description: input.description ?? existing.description,
            inputSchemaJson: input.inputSchema ?? existing.inputSchemaJson,
            httpMethod: input.httpMethod ?? existing.httpMethod,
            httpPath: input.httpPath ?? existing.httpPath,
            publishState: input.publishState ?? existing.publishState,
            lastSyncedAt: input.lastSyncedAt ?? existing.lastSyncedAt,
            catalogVersion,
            updatedAt: now,
          })
          .where(
            and(
              eq(mcpTools.id, existing.id),
              eq(mcpTools.orgId, input.organizationId),
              eq(mcpTools.projectId, input.projectId),
            ),
          ),
      ]);
      return this.readTool(this.db, input.organizationId, input.projectId, existing.id);
    }

    const id = createMcpToolId();
    await this.db.batch([
      bump,
      this.db.insert(mcpTools).values({
        id,
        orgId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        normalizedToolName: normalizedName,
        title: input.title.trim(),
        description: input.description ?? '',
        inputSchemaJson: input.inputSchema ?? {},
        httpMethod: input.httpMethod ?? null,
        httpPath: input.httpPath ?? null,
        publishState: input.publishState ?? 'draft',
        catalogVersion,
        lastSyncedAt: input.lastSyncedAt ?? null,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    return this.readTool(this.db, input.organizationId, input.projectId, id);
  }

  async setPublishState(input: {
    organizationId: string;
    projectId: string;
    toolId: string;
    publishState: McpPublishState;
  }): Promise<McpToolRecord> {
    const now = this.now();
    await this.assertToolOn(this.db, input.organizationId, input.projectId, input.toolId);
    await this.db.batch([
      buildBumpMcpVersionStatement({
        db: this.db,
        projectId: input.projectId,
        organizationId: input.organizationId,
        domain: 'catalog',
        now,
      }),
      this.db
        .update(mcpTools)
        .set({
          publishState: input.publishState,
          catalogVersion: mcpVersionExpression(input.projectId, 'catalog'),
          updatedAt: now,
        })
        .where(
          and(
            eq(mcpTools.id, input.toolId),
            eq(mcpTools.orgId, input.organizationId),
            eq(mcpTools.projectId, input.projectId),
          ),
        ),
    ]);
    return this.readTool(this.db, input.organizationId, input.projectId, input.toolId);
  }

  async deleteTool(input: {
    organizationId: string;
    projectId: string;
    toolId: string;
  }): Promise<void> {
    const now = this.now();
    await this.assertToolOn(this.db, input.organizationId, input.projectId, input.toolId);
    await this.db.batch([
      buildBumpMcpVersionStatement({
        db: this.db,
        projectId: input.projectId,
        organizationId: input.organizationId,
        domain: 'catalog',
        now,
      }),
      this.db
        .update(mcpTools)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(mcpTools.id, input.toolId),
            eq(mcpTools.orgId, input.organizationId),
            eq(mcpTools.projectId, input.projectId),
            isNull(mcpTools.deletedAt),
          ),
        ),
    ]);
  }

  async getCatalogVersion(projectId: string): Promise<number> {
    const versions = await readMcpRevisions(this.db, projectId);
    return versions.catalogVersion;
  }

  private async findActiveTool(
    db: McpQueryable,
    input: {
      organizationId: string;
      projectId: string;
      normalizedToolName: string;
    },
  ): Promise<typeof mcpTools.$inferSelect | undefined> {
    const predicates = [
      eq(mcpTools.orgId, input.organizationId),
      eq(mcpTools.projectId, input.projectId),
      eq(mcpTools.normalizedToolName, input.normalizedToolName),
      isNull(mcpTools.deletedAt),
    ];
    return db
      .select()
      .from(mcpTools)
      .where(and(...predicates))
      .limit(1)
      .then((rows) => rows[0]);
  }

  private async readTool(
    db: McpQueryable,
    organizationId: string,
    projectId: string,
    toolId: string,
  ): Promise<McpToolRecord> {
    return mapMcpTool(await this.assertToolOn(db, organizationId, projectId, toolId));
  }

  private async assertTool(
    organizationId: string,
    projectId: string,
    toolId: string,
  ): Promise<typeof mcpTools.$inferSelect> {
    return this.assertToolOn(this.db, organizationId, projectId, toolId);
  }

  private async assertToolOn(
    db: McpQueryable,
    organizationId: string,
    projectId: string,
    toolId: string,
  ): Promise<typeof mcpTools.$inferSelect> {
    const row = await db
      .select()
      .from(mcpTools)
      .where(
        and(
          eq(mcpTools.id, toolId),
          eq(mcpTools.orgId, organizationId),
          eq(mcpTools.projectId, projectId),
          isNull(mcpTools.deletedAt),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new Error('MCP tool was not found');
    return row;
  }
}

export function createDrizzleMcpCatalogStore(
  options: DrizzleMcpCatalogStoreOptions,
): DrizzleMcpCatalogStore {
  return new DrizzleMcpCatalogStore(options.db, options.now);
}
