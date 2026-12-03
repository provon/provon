import { and, eq } from 'drizzle-orm';
import { createMcpCredentialAuditId } from '@provon/mcp/credential-audit';
import type { McpDb } from '../db/scopes.js';
import type {
  McpCredentialAuditAction,
  McpCredentialAuditActorKind,
  McpCredentialAuditOutcome,
} from '../schema/mcp.js';
import { mcpCredentialAuditEvents } from '../schema/mcp.js';
import { mapMcpCredentialAuditEvent, type McpCredentialAuditEventRecord } from './records.js';

export interface AppendMcpCredentialAuditInput {
  organizationId: string;
  projectId: string;
  serverId: string;
  credentialId?: string | null;
  actorKind: McpCredentialAuditActorKind;
  actorRef: string;
  action: McpCredentialAuditAction;
  outcome: McpCredentialAuditOutcome;
}

export interface DrizzleMcpCredentialAuditStoreOptions {
  db: McpDb;
  now?: () => number;
}

/**
 * Append-only store for credential lifecycle audit events.
 *
 * There is deliberately no update or delete method: every transition is one
 * immutable row. The store validates no secret, parameter, or result body is
 * passed — the input shape itself forbids them.
 */
export class DrizzleMcpCredentialAuditStore {
  private readonly now: () => number;

  constructor(
    private readonly db: McpDb,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  async append(input: AppendMcpCredentialAuditInput): Promise<McpCredentialAuditEventRecord> {
    const id = createMcpCredentialAuditId();
    const createdAt = this.now();
    await this.db.insert(mcpCredentialAuditEvents).values({
      id,
      orgId: input.organizationId,
      projectId: input.projectId,
      serverId: input.serverId,
      credentialId: input.credentialId ?? null,
      actorKind: input.actorKind,
      actorRef: input.actorRef,
      action: input.action,
      outcome: input.outcome,
      createdAt,
    });
    return this.getEvent(input.organizationId, input.projectId, id);
  }

  /** Read the audit trail for one server, oldest first. */
  async listForServer(input: {
    organizationId: string;
    projectId: string;
    serverId: string;
  }): Promise<McpCredentialAuditEventRecord[]> {
    const rows = await this.db
      .select()
      .from(mcpCredentialAuditEvents)
      .where(
        and(
          eq(mcpCredentialAuditEvents.orgId, input.organizationId),
          eq(mcpCredentialAuditEvents.projectId, input.projectId),
          eq(mcpCredentialAuditEvents.serverId, input.serverId),
        ),
      )
      .orderBy(
        // SQLite keeps inserted order on an unordered tie-break; createdAt is the
        // honest ordering key for an append-only log.
        mcpCredentialAuditEvents.createdAt,
        mcpCredentialAuditEvents.id,
      );
    return rows.map(mapMcpCredentialAuditEvent);
  }

  private async getEvent(
    organizationId: string,
    projectId: string,
    id: string,
  ): Promise<McpCredentialAuditEventRecord> {
    const row = await this.db
      .select()
      .from(mcpCredentialAuditEvents)
      .where(
        and(
          eq(mcpCredentialAuditEvents.id, id),
          eq(mcpCredentialAuditEvents.orgId, organizationId),
          eq(mcpCredentialAuditEvents.projectId, projectId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new Error('MCP credential audit event was not found');
    return mapMcpCredentialAuditEvent(row);
  }
}

export function createDrizzleMcpCredentialAuditStore(
  options: DrizzleMcpCredentialAuditStoreOptions,
): DrizzleMcpCredentialAuditStore {
  return new DrizzleMcpCredentialAuditStore(options.db, options.now);
}
