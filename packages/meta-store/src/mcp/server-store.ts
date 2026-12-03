import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { decryptMcpCredential, encryptMcpCredential } from '@provon/mcp/credential-secrets';
import {
  isMcpCredentialAuthMethod,
  isMcpServerCredentialKind,
  createMcpCredentialId,
} from '@provon/mcp/credentials';
import {
  createMcpCredentialAuditId,
  type McpCredentialAuditAction,
  type McpCredentialAuditActorKind,
} from '@provon/mcp/credential-audit';
import { createMcpServerId } from '@provon/mcp/servers';
import type { McpDb } from '../db/scopes.js';
import { assertJsonByteSize } from '../db/json-size.js';
import type {
  McpAuthStatus,
  McpCredentialAuthMethod,
  McpServerConnectionStatus,
  McpServerCredentialKind,
  McpServerSourceKind,
} from '../schema/mcp.js';
import { mcpCredentialAuditEvents, mcpServerCredentials, mcpServers } from '../schema/mcp.js';
import {
  mapMcpServer,
  mapMcpServerCredential,
  toMcpServerCredentialView,
  type McpServerCredentialRecord,
  type McpServerCredentialView,
  type McpServerRecord,
} from './records.js';

export interface CreateMcpServerInput {
  organizationId: string;
  projectId: string;
  displayName: string;
  sourceKind: McpServerSourceKind;
  baseUrl?: string | null;
  openapiSpec?: Record<string, unknown> | null;
  enabled?: boolean;
  connectionStatus?: McpServerConnectionStatus;
}

export interface UpdateMcpServerInput {
  organizationId: string;
  projectId: string;
  serverId: string;
  displayName?: string;
  enabled?: boolean;
  baseUrl?: string | null;
  openapiSpec?: Record<string, unknown> | null;
  connectionStatus?: McpServerConnectionStatus;
  lastPingAt?: number | null;
}

export interface CreateMcpServerCredentialInput {
  organizationId: string;
  projectId: string;
  serverId: string;
  label?: string | null;
  /** Plaintext upstream credential; sealed at rest, never returned by list APIs. */
  secret: string;
  kind?: McpServerCredentialKind;
  /** Finite whitelist; the outbound header is derived from this value. */
  authMethod: McpCredentialAuthMethod;
  enabled?: boolean;
}

export interface UpdateMcpServerCredentialInput {
  organizationId: string;
  projectId: string;
  serverId: string;
  credentialId: string;
  label?: string | null;
  enabled?: boolean;
}

export interface RotateMcpServerCredentialInput {
  organizationId: string;
  projectId: string;
  serverId: string;
  credentialId: string;
  secret: string;
  actor: McpCredentialActor;
}

/**
 * Who triggered a credential lifecycle transition. Audit rows carry ONLY this —
 * never the secret, request parameters, or upstream result bodies.
 */
export interface McpCredentialActor {
  kind: McpCredentialAuditActorKind;
  ref: string;
}

interface CredentialScope {
  organizationId: string;
  projectId: string;
  serverId: string;
  credentialId: string;
}

export interface DrizzleMcpServerStoreOptions {
  db: McpDb;
  credentialSecretKey: string;
  now?: () => number;
}

/**
 * The result of resolving the primary credential for the outbound path. The
 * `credentialIdentity` pairs the stable row id with the monotonic
 * `secretVersion`: the connection pool hashes it to detect rotation (a new
 * credential row, or a rotated secret on the same row) and rebuild upstream
 * connections. It is NOT the secret and is safe to cache; it must never be
 * logged.
 */
export interface ResolvedMcpCredential {
  secret: string;
  authMethod: McpCredentialAuthMethod;
  credentialId: string;
  secretVersion: number;
}

export class DrizzleMcpServerStore {
  private readonly now: () => number;

  constructor(
    private readonly db: McpDb,
    private readonly credentialSecretKey: string,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  async listServers(input: {
    organizationId: string;
    projectId: string;
    includeDisabled?: boolean;
  }): Promise<McpServerRecord[]> {
    const predicates = [
      eq(mcpServers.orgId, input.organizationId),
      eq(mcpServers.projectId, input.projectId),
      isNull(mcpServers.deletedAt),
    ];
    if (!input.includeDisabled) predicates.push(eq(mcpServers.enabled, true));
    const rows = await this.db
      .select()
      .from(mcpServers)
      .where(and(...predicates))
      .orderBy(asc(mcpServers.displayName), asc(mcpServers.id));
    return rows.map(mapMcpServer);
  }

  async getServer(input: {
    organizationId: string;
    projectId: string;
    serverId: string;
  }): Promise<McpServerRecord> {
    const row = await this.assertServer(input.organizationId, input.projectId, input.serverId);
    return mapMcpServer(row);
  }

  async createServer(input: CreateMcpServerInput): Promise<McpServerRecord> {
    if (input.openapiSpec !== undefined && input.openapiSpec !== null) {
      assertJsonByteSize(input.openapiSpec, 'OpenAPI specification');
    }
    const now = this.now();
    const id = createMcpServerId();
    await this.db.insert(mcpServers).values({
      id,
      orgId: input.organizationId,
      projectId: input.projectId,
      displayName: input.displayName.trim(),
      sourceKind: input.sourceKind,
      baseUrl: nullableText(input.baseUrl),
      openapiSpecJson: input.openapiSpec ?? null,
      enabled: input.enabled ?? true,
      connectionStatus: input.connectionStatus ?? 'unknown',
      // Fresh servers start optimistically anonymous; the first probe flips this
      // axis to the discovered posture (missing / active / invalid).
      authStatus: 'not_required',
      createdAt: now,
      updatedAt: now,
    });
    return this.getServer({
      organizationId: input.organizationId,
      projectId: input.projectId,
      serverId: id,
    });
  }

  async updateServer(input: UpdateMcpServerInput): Promise<McpServerRecord> {
    if (input.openapiSpec !== undefined && input.openapiSpec !== null) {
      assertJsonByteSize(input.openapiSpec, 'OpenAPI specification');
    }
    await this.assertServer(input.organizationId, input.projectId, input.serverId);
    const updates: Partial<typeof mcpServers.$inferInsert> = { updatedAt: this.now() };
    if (input.displayName !== undefined) updates.displayName = input.displayName.trim();
    if (input.enabled !== undefined) updates.enabled = input.enabled;
    if (input.baseUrl !== undefined) updates.baseUrl = nullableText(input.baseUrl);
    if (input.openapiSpec !== undefined) updates.openapiSpecJson = input.openapiSpec;
    if (input.connectionStatus !== undefined) updates.connectionStatus = input.connectionStatus;
    if (input.lastPingAt !== undefined) updates.lastPingAt = input.lastPingAt;
    await this.db
      .update(mcpServers)
      .set(updates)
      .where(
        and(
          eq(mcpServers.id, input.serverId),
          eq(mcpServers.orgId, input.organizationId),
          eq(mcpServers.projectId, input.projectId),
          isNull(mcpServers.deletedAt),
        ),
      );
    return this.getServer({
      organizationId: input.organizationId,
      projectId: input.projectId,
      serverId: input.serverId,
    });
  }

  /**
   * Write the probe-discovered authentication posture directly onto the server
   * axis. This is the ONLY write entry for the probe path (anonymous discovery
   * success → `not_required`; anonymous 401 with no credential → `missing`;
   * authenticated 401 → `invalid`). It is a single-column update and carries no
   * audit row: it is a server-axis fact, not a credential lifecycle transition.
   */
  async recordServerAuthStatus(input: {
    organizationId: string;
    projectId: string;
    serverId: string;
    authStatus: McpAuthStatus;
  }): Promise<McpServerRecord> {
    await this.assertServer(input.organizationId, input.projectId, input.serverId);
    await this.db
      .update(mcpServers)
      .set({ authStatus: input.authStatus, updatedAt: this.now() })
      .where(
        and(
          eq(mcpServers.id, input.serverId),
          eq(mcpServers.orgId, input.organizationId),
          eq(mcpServers.projectId, input.projectId),
          isNull(mcpServers.deletedAt),
        ),
      );
    return this.getServer({
      organizationId: input.organizationId,
      projectId: input.projectId,
      serverId: input.serverId,
    });
  }

  async deleteServer(input: {
    organizationId: string;
    projectId: string;
    serverId: string;
  }): Promise<void> {
    await this.assertServer(input.organizationId, input.projectId, input.serverId);
    const now = this.now();
    await this.db
      .update(mcpServers)
      .set({ enabled: false, deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(mcpServers.id, input.serverId),
          eq(mcpServers.orgId, input.organizationId),
          eq(mcpServers.projectId, input.projectId),
          isNull(mcpServers.deletedAt),
        ),
      );
  }

  async listCredentials(input: {
    organizationId: string;
    projectId: string;
    serverId: string;
    includeDisabled?: boolean;
  }): Promise<McpServerCredentialView[]> {
    await this.assertServer(input.organizationId, input.projectId, input.serverId);
    const predicates = [
      eq(mcpServerCredentials.orgId, input.organizationId),
      eq(mcpServerCredentials.projectId, input.projectId),
      eq(mcpServerCredentials.serverId, input.serverId),
      isNull(mcpServerCredentials.deletedAt),
    ];
    if (!input.includeDisabled) predicates.push(eq(mcpServerCredentials.enabled, true));
    const rows = await this.db
      .select()
      .from(mcpServerCredentials)
      .where(and(...predicates))
      // Primary first, then by creation order — no numeric priority column.
      .orderBy(
        sql`CASE WHEN ${mcpServerCredentials.role} = 'primary' THEN 0 ELSE 1 END`,
        asc(mcpServerCredentials.createdAt),
        asc(mcpServerCredentials.id),
      );
    return rows.map((row) => toMcpServerCredentialView(mapMcpServerCredential(row)));
  }

  /**
   * Project the callable auth posture for several servers in two bounded IN
   * queries, replacing the per-server getServer/listCredentials N+1 on catalog
   * reads. A server is callable when its persisted axis is `active` or
   * `not_required`, and an `active` axis still has an enabled primary.
   * Unknown or soft-deleted server ids are simply absent from the result.
   */
  async listCallableServerIds(input: {
    organizationId: string;
    projectId: string;
    serverIds: readonly string[];
  }): Promise<ReadonlySet<string>> {
    if (input.serverIds.length === 0) return new Set();
    const ids = [...new Set(input.serverIds)];
    const [servers, activePrimaryServers] = await Promise.all([
      this.db
        .select({ id: mcpServers.id, authStatus: mcpServers.authStatus })
        .from(mcpServers)
        .where(
          and(
            eq(mcpServers.orgId, input.organizationId),
            eq(mcpServers.projectId, input.projectId),
            inArray(mcpServers.id, ids),
            isNull(mcpServers.deletedAt),
          ),
        ),
      this.db
        .selectDistinct({ serverId: mcpServerCredentials.serverId })
        .from(mcpServerCredentials)
        .where(
          and(
            eq(mcpServerCredentials.orgId, input.organizationId),
            eq(mcpServerCredentials.projectId, input.projectId),
            inArray(mcpServerCredentials.serverId, ids),
            eq(mcpServerCredentials.role, 'primary'),
            eq(mcpServerCredentials.enabled, true),
            isNull(mcpServerCredentials.deletedAt),
          ),
        ),
    ]);
    const withEnabledPrimary = new Set(activePrimaryServers.map((row) => row.serverId));
    return new Set(
      servers
        .filter((server) => {
          if (server.authStatus === 'not_required') return true;
          if (server.authStatus === 'active') return withEnabledPrimary.has(server.id);
          return false;
        })
        .map((server) => server.id),
    );
  }

  /**
   * Create a sealed backup credential AND append its `credential_created` audit
   * row in ONE `db.batch()`: if the audit insert fails, the credential insert
   * rolls back with it, so a business state never outlives its record.
   *
   * A freshly created credential is ALWAYS a backup. It becomes primary only
   * after its own isolation verification through {@link promoteCredentialAsPrimary};
   * accepting role='primary' here would insert an unverified primary and race
   * the one-active-primary invariant.
   */
  async createCredential(
    input: CreateMcpServerCredentialInput & { actor: McpCredentialActor },
  ): Promise<McpServerCredentialView> {
    await this.assertServer(input.organizationId, input.projectId, input.serverId);
    const kind = input.kind ?? 'static_secret';
    if (!isMcpServerCredentialKind(kind)) {
      throw new Error(`Unsupported MCP server credential kind '${kind}'`);
    }
    if (!isMcpCredentialAuthMethod(input.authMethod)) {
      throw new Error(`Unsupported MCP credential auth method '${input.authMethod}'`);
    }
    const now = this.now();
    const id = createMcpCredentialId();
    const encryptedSecret = await this.sealCredentialSecret(input.projectId, id, input.secret);
    const statements: BatchItem<'sqlite'>[] = [
      this.db.insert(mcpServerCredentials).values({
        id,
        orgId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        label: nullableText(input.label),
        kind,
        authMethod: input.authMethod,
        role: 'backup',
        encryptedSecret,
        enabled: input.enabled ?? true,
        secretVersion: 1,
        lastVerifiedAt: null,
        createdAt: now,
        updatedAt: now,
      }),
      this.buildAuditInsert({
        organizationId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        credentialId: id,
        actor: input.actor,
        action: 'credential_created',
        outcome: 'succeeded',
        now,
      }),
    ];
    await this.runBatch(statements);
    return this.getCredentialView(input.organizationId, input.projectId, input.serverId, id);
  }

  /** Edit non-secret credential metadata. Lifecycle state has dedicated methods. */
  async updateCredential(input: UpdateMcpServerCredentialInput): Promise<McpServerCredentialView> {
    await this.assertCredential(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
    const updates: Partial<typeof mcpServerCredentials.$inferInsert> = { updatedAt: this.now() };
    if (input.label !== undefined) updates.label = nullableText(input.label);
    if (input.enabled !== undefined) updates.enabled = input.enabled;
    await this.db.update(mcpServerCredentials).set(updates).where(this.credentialScopeWhere(input));
    return this.getCredentialView(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
  }

  /** Atomically replace secret material, bump its version, and append its audit event. */
  async rotateCredential(input: RotateMcpServerCredentialInput): Promise<McpServerCredentialView> {
    const record = await this.assertCredential(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
    const now = this.now();
    const encryptedSecret = await this.sealCredentialSecret(
      input.projectId,
      input.credentialId,
      input.secret,
    );
    await this.runBatch([
      this.db
        .update(mcpServerCredentials)
        .set({
          encryptedSecret,
          secretVersion: record.secretVersion + 1,
          updatedAt: now,
        })
        .where(this.credentialScopeWhere(input)),
      this.buildAuditInsert({
        organizationId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        credentialId: input.credentialId,
        actor: input.actor,
        action: 'credential_rotated',
        outcome: 'succeeded',
        now,
      }),
    ]);
    return this.getCredentialView(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
  }

  /**
   * Record a successful isolation verification: stamp `lastVerifiedAt`, and when
   * the verified credential IS the primary, flip the server axis to `active`. The
   * credential write and the `credential_tested` audit row commit together.
   */
  async recordCredentialTestSuccess(
    input: CredentialScope & { actor: McpCredentialActor; verifiedAt?: number },
  ): Promise<McpServerCredentialView> {
    const record = await this.assertCredential(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
    const now = this.now();
    const verifiedAt = input.verifiedAt ?? now;

    const statements: BatchItem<'sqlite'>[] = [
      this.db
        .update(mcpServerCredentials)
        .set({ lastVerifiedAt: verifiedAt, updatedAt: now })
        .where(this.credentialScopeWhere(input)),
    ];
    // A verified primary proves the outbound identity works: the axis is active.
    if (record.role === 'primary') {
      statements.push(this.buildServerAuthStatusUpdate(input, 'active', now));
    }
    statements.push(
      this.buildAuditInsert({
        organizationId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        credentialId: input.credentialId,
        actor: input.actor,
        action: 'credential_tested',
        outcome: 'succeeded',
        now,
      }),
    );
    await this.runBatch(statements);
    return this.getCredentialView(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
  }

  /**
   * Record a failed isolation verification. `lastVerifiedAt` is deliberately left
   * untouched so the candidate stays ineligible for cutover. When the failed
   * credential IS the primary, the server axis flips to `invalid` (the configured
   * secret was rejected upstream). The axis write and the
   * `credential_test_failed` audit row commit together.
   */
  async recordCredentialTestFailure(
    input: CredentialScope & { actor: McpCredentialActor },
  ): Promise<void> {
    const record = await this.assertCredential(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
    const now = this.now();
    const statements: BatchItem<'sqlite'>[] = [];
    if (record.role === 'primary') {
      statements.push(this.buildServerAuthStatusUpdate(input, 'invalid', now));
    }
    statements.push(
      this.buildAuditInsert({
        organizationId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        credentialId: input.credentialId,
        actor: input.actor,
        action: 'credential_test_failed',
        outcome: 'failed',
        now,
      }),
    );
    await this.runBatch(statements);
  }

  /**
   * Atomically promote a verified candidate credential to the server's primary,
   * flip the auth axis to `active`, and append the `credential_promoted` audit
   * row — all in one `db.batch()`. Isolation verification happens first
   * (outside the write set): the candidate must exist, be enabled, and carry a
   * `lastVerifiedAt`. The cutover demotes EVERY existing primary before
   * promoting the candidate so at no instant do two active primaries exist.
   */
  async promoteCredentialAsPrimary(
    input: CredentialScope & { actor: McpCredentialActor; verifiedAt?: number },
  ): Promise<McpServerCredentialView> {
    await this.assertServer(input.organizationId, input.projectId, input.serverId);
    const now = this.now();

    const candidate = await this.findActiveCredential(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
    if (!candidate) {
      throw new Error('MCP server credential was not found');
    }
    if (!candidate.enabled) {
      throw new Error('Cannot promote a paused MCP server credential');
    }
    if (candidate.lastVerifiedAt === null) {
      throw new Error(
        'Cannot promote an MCP server credential that has not been isolation-verified',
      );
    }

    // Idempotent: the candidate is already the active primary.
    if (candidate.role === 'primary') {
      // Still record the promotion audit and reassert the active axis.
      const statements: BatchItem<'sqlite'>[] = [
        this.buildServerAuthStatusUpdate(input, 'active', now),
        this.buildAuditInsert({
          organizationId: input.organizationId,
          projectId: input.projectId,
          serverId: input.serverId,
          credentialId: candidate.id,
          actor: input.actor,
          action: 'credential_promoted',
          outcome: 'succeeded',
          now,
        }),
      ];
      await this.runBatch(statements);
      return this.getCredentialView(
        input.organizationId,
        input.projectId,
        input.serverId,
        candidate.id,
      );
    }

    // Demote EVERY primary on this server — active or paused — before promoting
    // the candidate, so at no instant do two active primaries exist.
    const demoteAllPrimaries = this.db
      .update(mcpServerCredentials)
      .set({ role: 'backup', updatedAt: now })
      .where(
        and(
          eq(mcpServerCredentials.orgId, input.organizationId),
          eq(mcpServerCredentials.projectId, input.projectId),
          eq(mcpServerCredentials.serverId, input.serverId),
          eq(mcpServerCredentials.role, 'primary'),
          isNull(mcpServerCredentials.deletedAt),
        ),
      );

    const promote = this.db
      .update(mcpServerCredentials)
      .set({
        role: 'primary',
        enabled: true,
        lastVerifiedAt: input.verifiedAt ?? now,
        updatedAt: now,
      })
      .where(
        and(
          eq(mcpServerCredentials.id, candidate.id),
          eq(mcpServerCredentials.orgId, input.organizationId),
          eq(mcpServerCredentials.projectId, input.projectId),
          eq(mcpServerCredentials.serverId, input.serverId),
          isNull(mcpServerCredentials.deletedAt),
        ),
      );

    const statements: BatchItem<'sqlite'>[] = [
      demoteAllPrimaries,
      promote,
      this.buildServerAuthStatusUpdate(input, 'active', now),
      this.buildAuditInsert({
        organizationId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        credentialId: candidate.id,
        actor: input.actor,
        action: 'credential_promoted',
        outcome: 'succeeded',
        now,
      }),
    ];
    await this.runBatch(statements);

    return this.getCredentialView(
      input.organizationId,
      input.projectId,
      input.serverId,
      candidate.id,
    );
  }

  /**
   * Pause a credential: held for cutover but never used on the outbound path.
   * Pausing is an operational hold, NOT an auth-posture change — the persisted
   * `authStatus` axis is left untouched. The credential update and the
   * `credential_paused` audit row commit together.
   */
  async pauseCredential(
    input: CredentialScope & { actor: McpCredentialActor },
  ): Promise<McpServerCredentialView> {
    return this.setCredentialEnabled(input, false);
  }

  /**
   * Resume a previously paused credential. Like pause, this does NOT reclassify
   * the auth axis; the next outbound probe re-stamps it. The credential update
   * and the `credential_resumed` audit row commit together.
   */
  async resumeCredential(
    input: CredentialScope & { actor: McpCredentialActor },
  ): Promise<McpServerCredentialView> {
    return this.setCredentialEnabled(input, true);
  }

  /**
   * Revoke (soft-delete) a credential. If this was the last remaining credential
   * for the server, the axis flips to `revoked`; otherwise the next probe
   * re-discovers the posture. The soft-delete, the optional axis write, and the
   * `credential_revoked` audit row commit together.
   */
  async revokeCredential(input: CredentialScope & { actor: McpCredentialActor }): Promise<void> {
    await this.assertCredential(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
    const now = this.now();
    const remaining = await this.countNonDeletedCredentials(
      input.organizationId,
      input.projectId,
      input.serverId,
    );
    const statements: BatchItem<'sqlite'>[] = [
      this.db
        .update(mcpServerCredentials)
        .set({ enabled: false, deletedAt: now, updatedAt: now })
        .where(this.credentialScopeWhere(input)),
    ];
    // Revoking the LAST credential leaves no identity at all.
    if (remaining <= 1) {
      statements.push(this.buildServerAuthStatusUpdate(input, 'revoked', now));
    }
    statements.push(
      this.buildAuditInsert({
        organizationId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        credentialId: input.credentialId,
        actor: input.actor,
        action: 'credential_revoked',
        outcome: 'succeeded',
        now,
      }),
    );
    await this.runBatch(statements);
  }

  /** Read a single credential's management view (no secret material). */
  async getCredential(input: CredentialScope): Promise<McpServerCredentialView> {
    return this.getCredentialView(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
  }

  /**
   * Unseal the active primary credential for a server. Called only on the
   * outbound call path: the plaintext leaves this method only to be projected
   * into the resolved outbound auth header, never returned through the
   * management API. Returns `null` when the server has no active primary (auth
   * not required → anonymous upstream call).
   *
   * The returned `credentialId` + `secretVersion` form the non-secret
   * `credentialIdentity` the connection pool uses for rotation detection.
   */
  async unsealActiveCredential(input: {
    organizationId: string;
    projectId: string;
    serverId: string;
  }): Promise<ResolvedMcpCredential | null> {
    const row = await this.findActivePrimary(input.organizationId, input.projectId, input.serverId);
    if (!row) return null;
    return this.unsealRow(input.projectId, row);
  }

  /**
   * Unseal a single, explicitly addressed credential by id — the seam used to
   * isolate-test a backup/candidate before it is promoted. Unlike
   * {@link unsealActiveCredential} this does NOT select the primary: the caller
   * names the exact credential and all four scope keys must match a non-revoked
   * row, otherwise it throws. The formal outbound routing still goes through the
   * primary; this never changes which credential is selected on the hot path.
   */
  async unsealCredential(input: CredentialScope): Promise<ResolvedMcpCredential> {
    const record = await this.assertCredential(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
    return this.unsealRow(input.projectId, record);
  }

  private async unsealRow(
    projectId: string,
    row: McpServerCredentialRecord,
  ): Promise<ResolvedMcpCredential> {
    const sealed = JSON.parse(
      await decryptMcpCredential({
        authSecret: this.credentialSecretKey,
        projectId,
        credentialId: row.id,
        encryptedSecret: row.encryptedSecret,
      }),
    ) as { token?: string };
    if (typeof sealed.token !== 'string') {
      throw new Error('MCP server credential secret was not readable');
    }
    return {
      secret: sealed.token,
      authMethod: row.authMethod,
      credentialId: row.id,
      secretVersion: row.secretVersion,
    };
  }

  private async setCredentialEnabled(
    input: CredentialScope & { actor: McpCredentialActor },
    enabled: boolean,
  ): Promise<McpServerCredentialView> {
    const record = await this.assertCredential(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
    const now = this.now();

    // Resume (enabling) must never create a second active primary. Role is owned
    // by `promoteCredentialAsPrimary`; when a previously-primary credential is
    // resumed after a cutover (another primary is active), restore it as a
    // `backup` rather than colliding with the one-active-primary unique index.
    let roleOverride: 'primary' | 'backup' | undefined;
    if (enabled && record.role === 'primary') {
      const otherPrimary = await this.findActivePrimary(
        input.organizationId,
        input.projectId,
        input.serverId,
      );
      if (otherPrimary && otherPrimary.id !== record.id) {
        roleOverride = 'backup';
      }
    }

    const statements: BatchItem<'sqlite'>[] = [
      this.db
        .update(mcpServerCredentials)
        .set({
          enabled,
          updatedAt: now,
          ...(roleOverride ? { role: roleOverride } : {}),
        })
        .where(this.credentialScopeWhere(input)),
      this.buildAuditInsert({
        organizationId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        credentialId: input.credentialId,
        actor: input.actor,
        action: enabled ? 'credential_resumed' : 'credential_paused',
        outcome: 'succeeded',
        now,
      }),
    ];
    await this.runBatch(statements);
    return this.getCredentialView(
      input.organizationId,
      input.projectId,
      input.serverId,
      input.credentialId,
    );
  }

  /**
   * Execute a set of prepared statements atomically. Drizzle's `batch` requires a
   * non-empty tuple; callers build the statement list conditionally, so this
   * single cast is the one place the tuple shape is asserted.
   */
  private async runBatch(items: BatchItem<'sqlite'>[]): Promise<unknown[]> {
    return this.db.batch(items as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]);
  }

  private buildAuditInsert(input: {
    organizationId: string;
    projectId: string;
    serverId: string;
    credentialId: string;
    actor: McpCredentialActor;
    action: McpCredentialAuditAction;
    outcome: 'succeeded' | 'failed';
    now: number;
  }) {
    return this.db.insert(mcpCredentialAuditEvents).values({
      id: createMcpCredentialAuditId(),
      orgId: input.organizationId,
      projectId: input.projectId,
      serverId: input.serverId,
      credentialId: input.credentialId,
      actorKind: input.actor.kind,
      actorRef: input.actor.ref,
      action: input.action,
      outcome: input.outcome,
      createdAt: input.now,
    });
  }

  private buildServerAuthStatusUpdate(
    scope: { organizationId: string; projectId: string; serverId: string },
    authStatus: McpAuthStatus,
    now: number,
  ) {
    return this.db
      .update(mcpServers)
      .set({ authStatus, updatedAt: now })
      .where(
        and(
          eq(mcpServers.id, scope.serverId),
          eq(mcpServers.orgId, scope.organizationId),
          eq(mcpServers.projectId, scope.projectId),
          isNull(mcpServers.deletedAt),
        ),
      );
  }

  private credentialScopeWhere(scope: CredentialScope) {
    return and(
      eq(mcpServerCredentials.id, scope.credentialId),
      eq(mcpServerCredentials.orgId, scope.organizationId),
      eq(mcpServerCredentials.projectId, scope.projectId),
      eq(mcpServerCredentials.serverId, scope.serverId),
      isNull(mcpServerCredentials.deletedAt),
    );
  }

  private async countNonDeletedCredentials(
    organizationId: string,
    projectId: string,
    serverId: string,
  ): Promise<number> {
    const rows = await this.db
      .select({ id: mcpServerCredentials.id })
      .from(mcpServerCredentials)
      .where(
        and(
          eq(mcpServerCredentials.orgId, organizationId),
          eq(mcpServerCredentials.projectId, projectId),
          eq(mcpServerCredentials.serverId, serverId),
          isNull(mcpServerCredentials.deletedAt),
        ),
      );
    return rows.length;
  }

  private async findActiveCredential(
    organizationId: string,
    projectId: string,
    serverId: string,
    credentialId: string,
  ): Promise<McpServerCredentialRecord | null> {
    const row = await this.db
      .select()
      .from(mcpServerCredentials)
      .where(
        and(
          eq(mcpServerCredentials.id, credentialId),
          eq(mcpServerCredentials.orgId, organizationId),
          eq(mcpServerCredentials.projectId, projectId),
          eq(mcpServerCredentials.serverId, serverId),
          isNull(mcpServerCredentials.deletedAt),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
    return row ? mapMcpServerCredential(row) : null;
  }

  private async findActivePrimary(
    organizationId: string,
    projectId: string,
    serverId: string,
  ): Promise<McpServerCredentialRecord | null> {
    const row = await this.db
      .select()
      .from(mcpServerCredentials)
      .where(
        and(
          eq(mcpServerCredentials.orgId, organizationId),
          eq(mcpServerCredentials.projectId, projectId),
          eq(mcpServerCredentials.serverId, serverId),
          eq(mcpServerCredentials.role, 'primary'),
          eq(mcpServerCredentials.enabled, true),
          isNull(mcpServerCredentials.deletedAt),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
    return row ? mapMcpServerCredential(row) : null;
  }

  private async assertServer(
    organizationId: string,
    projectId: string,
    serverId: string,
  ): Promise<typeof mcpServers.$inferSelect> {
    const row = await this.db
      .select()
      .from(mcpServers)
      .where(
        and(
          eq(mcpServers.id, serverId),
          eq(mcpServers.orgId, organizationId),
          eq(mcpServers.projectId, projectId),
          isNull(mcpServers.deletedAt),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new Error('MCP server was not found');
    return row;
  }

  private async assertCredential(
    organizationId: string,
    projectId: string,
    serverId: string,
    credentialId: string,
  ): Promise<McpServerCredentialRecord> {
    await this.assertServer(organizationId, projectId, serverId);
    const row = await this.db
      .select()
      .from(mcpServerCredentials)
      .where(
        and(
          eq(mcpServerCredentials.id, credentialId),
          eq(mcpServerCredentials.orgId, organizationId),
          eq(mcpServerCredentials.projectId, projectId),
          eq(mcpServerCredentials.serverId, serverId),
          isNull(mcpServerCredentials.deletedAt),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new Error('MCP server credential was not found');
    return mapMcpServerCredential(row);
  }

  private async getCredentialView(
    organizationId: string,
    projectId: string,
    serverId: string,
    credentialId: string,
  ): Promise<McpServerCredentialView> {
    const record = await this.assertCredential(organizationId, projectId, serverId, credentialId);
    return toMcpServerCredentialView(record);
  }

  private sealCredentialSecret(
    projectId: string,
    credentialId: string,
    secret: string,
  ): Promise<string> {
    return encryptMcpCredential({
      authSecret: this.credentialSecretKey,
      projectId,
      credentialId: credentialId,
      secret: JSON.stringify({ token: secret.trim() }),
    });
  }
}

export function createDrizzleMcpServerStore(
  options: DrizzleMcpServerStoreOptions,
): DrizzleMcpServerStore {
  return new DrizzleMcpServerStore(options.db, options.credentialSecretKey, options.now);
}

function nullableText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}
