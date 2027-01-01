import type { AuthDb } from '../db/scopes.js';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { apiKeys, organizations, projects } from '../schema/tenancy.js';

import { ForbiddenError, UnauthorizedError } from '@provon/auth/resolver';
import type {
  ApiKeyScopeContext,
  OrganizationRequestContext,
  RequestContext,
} from '@provon/auth/request-context';
import { hashProjectApiKey } from '@provon/auth/credentials/project-api-key-material';
import { normalizeProjectApiKeyCapabilities } from './api-key-capabilities.js';

export interface DrizzleProjectApiKeyAuthResolverOptions {
  /** Coalesces hot-path last-used writes. Defaults to one write per key per minute. */
  readonly lastUsedAtUpdateIntervalMs?: number;
  readonly now?: () => number;
  readonly runBackgroundTask?: (task: Promise<void>) => void;
}

const DEFAULT_LAST_USED_AT_UPDATE_INTERVAL_MS = 60_000;

interface ResolvedApiKeyRow {
  id: string;
  orgId: string;
  scope: 'org' | 'project';
  projectId: string | null;
  capabilities: ReturnType<typeof normalizeProjectApiKeyCapabilities>;
  lastUsedAt: number | null;
  /** Project row joined on the effective target; null when absent or deleted. */
  joinedProjectId: string | null;
}

export class DrizzleProjectApiKeyAuthResolver {
  private readonly lastUsedAtUpdateIntervalMs: number;
  private readonly now: () => number;
  private readonly runBackgroundTask: (task: Promise<void>) => void;

  constructor(
    private readonly db: AuthDb,
    opts: DrizzleProjectApiKeyAuthResolverOptions = {},
  ) {
    this.lastUsedAtUpdateIntervalMs =
      opts.lastUsedAtUpdateIntervalMs ?? DEFAULT_LAST_USED_AT_UPDATE_INTERVAL_MS;
    this.now = opts.now ?? (() => Date.now());
    this.runBackgroundTask =
      opts.runBackgroundTask ??
      ((task) => {
        void task.catch(() => undefined);
      });
  }

  async resolveSecretKey(
    secretKey: string | null | undefined,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext> {
    const row = await this.lookupKey(secretKey, requestedProjectId);

    let projectId: string;
    if (row.scope === 'project') {
      if (!row.projectId) throw new UnauthorizedError('invalid API key');
      if (requestedProjectId && requestedProjectId !== row.projectId) {
        throw new ForbiddenError(`API key is not scoped to project "${requestedProjectId}"`);
      }
      if (!row.joinedProjectId) throw new UnauthorizedError('invalid API key');
      projectId = row.projectId;
    } else {
      if (!requestedProjectId) {
        throw new ForbiddenError('organization API keys require a project target');
      }
      if (!row.joinedProjectId) {
        throw new ForbiddenError(
          `project "${requestedProjectId}" is not available for this API key`,
        );
      }
      projectId = requestedProjectId;
    }

    this.recordLastUsedAt(row.id, row.lastUsedAt, runBackgroundTask);
    return {
      organizationId: row.orgId,
      projectId,
      actor: {
        type: 'api_key',
        apiKeyId: row.id,
        apiKeyCapabilities: row.capabilities,
        apiKeyScope: apiKeyScopeContext(row),
        accessState: 'active',
      },
    };
  }

  /**
   * Resolves an API key without requiring a project target. Organization-scoped
   * keys return an organization request context; project-scoped keys keep their
   * project in the actor's `apiKeyScope`.
   */
  async resolveOrganizationSecretKey(
    secretKey: string | null | undefined,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<OrganizationRequestContext> {
    const row = await this.lookupKey(secretKey);
    if (row.scope === 'project' && (!row.projectId || !row.joinedProjectId)) {
      throw new UnauthorizedError('invalid API key');
    }
    this.recordLastUsedAt(row.id, row.lastUsedAt, runBackgroundTask);
    return {
      organizationId: row.orgId,
      actor: {
        type: 'api_key',
        apiKeyId: row.id,
        apiKeyCapabilities: row.capabilities,
        apiKeyScope: apiKeyScopeContext(row),
        accessState: 'active',
      },
    };
  }

  private async lookupKey(
    secretKey: string | null | undefined,
    requestedProjectId?: string,
  ): Promise<ResolvedApiKeyRow> {
    if (!secretKey) throw new UnauthorizedError('missing API key bearer token');

    const hashedSecretKey = await hashProjectApiKey(secretKey);
    const targetProjectId = requestedProjectId
      ? sql`${requestedProjectId}`
      : sql`${apiKeys.projectId}`;
    const row = await this.db
      .select({
        id: apiKeys.id,
        orgId: apiKeys.orgId,
        scope: apiKeys.scope,
        projectId: apiKeys.projectId,
        capabilities: apiKeys.capabilities,
        lastUsedAt: apiKeys.lastUsedAt,
        joinedProjectId: projects.id,
      })
      .from(apiKeys)
      .innerJoin(organizations, eq(organizations.id, apiKeys.orgId))
      .leftJoin(
        projects,
        and(
          eq(projects.id, targetProjectId),
          eq(projects.orgId, apiKeys.orgId),
          isNull(projects.deletedAt),
        ),
      )
      .where(
        and(
          eq(apiKeys.hashedSecretKey, hashedSecretKey),
          isNull(apiKeys.revokedAt),
          isNull(organizations.deletedAt),
        ),
      )
      .limit(1)
      .get();
    if (!row) throw new UnauthorizedError('invalid API key');
    return {
      id: row.id,
      orgId: row.orgId,
      scope: row.scope,
      projectId: row.projectId,
      capabilities: normalizeProjectApiKeyCapabilities(row.capabilities),
      lastUsedAt: row.lastUsedAt,
      joinedProjectId: row.joinedProjectId ?? null,
    };
  }

  private recordLastUsedAt(
    id: string,
    previousLastUsedAt: number | null,
    requestBackgroundTask?: (task: Promise<void>) => void,
  ): void {
    const now = this.now();
    if (previousLastUsedAt !== null && now - previousLastUsedAt < this.lastUsedAtUpdateIntervalMs) {
      return;
    }

    (requestBackgroundTask ?? this.runBackgroundTask)(
      this.db
        .update(apiKeys)
        .set({ lastUsedAt: now })
        .where(
          and(
            eq(apiKeys.id, id),
            isNull(apiKeys.revokedAt),
            previousLastUsedAt === null
              ? isNull(apiKeys.lastUsedAt)
              : eq(apiKeys.lastUsedAt, previousLastUsedAt),
          ),
        )
        .then(() => undefined),
    );
  }
}

function apiKeyScopeContext(row: ResolvedApiKeyRow): ApiKeyScopeContext {
  return row.scope === 'project' && row.projectId
    ? { type: 'project', orgId: row.orgId, projectId: row.projectId }
    : { type: 'organization', orgId: row.orgId };
}
