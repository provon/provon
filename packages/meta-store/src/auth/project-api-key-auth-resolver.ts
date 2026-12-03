import type { AuthDb } from '../db/scopes.js';
import { and, eq, isNull } from 'drizzle-orm';
import { apiKeys, organizations, projects } from '../schema/tenancy.js';

import { ForbiddenError, UnauthorizedError } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { hashProjectApiKey } from '@provon/auth/credentials/project-api-key-material';
import { normalizeProjectApiKeyCapabilities } from './api-key-capabilities.js';

export interface DrizzleProjectApiKeyAuthResolverOptions {
  /** Coalesces hot-path last-used writes. Defaults to one write per key per minute. */
  readonly lastUsedAtUpdateIntervalMs?: number;
  readonly now?: () => number;
  readonly runBackgroundTask?: (task: Promise<void>) => void;
}

const DEFAULT_LAST_USED_AT_UPDATE_INTERVAL_MS = 60_000;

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
    if (!secretKey) throw new UnauthorizedError('missing API key bearer token');

    const hashedSecretKey = await hashProjectApiKey(secretKey);
    const row = await this.db
      .select({
        id: apiKeys.id,
        orgId: apiKeys.orgId,
        projectId: apiKeys.projectId,
        capabilities: apiKeys.capabilities,
        projectJoinedId: projects.id,
        projectDeletedAt: projects.deletedAt,
        lastUsedAt: apiKeys.lastUsedAt,
      })
      .from(apiKeys)
      .innerJoin(organizations, eq(organizations.id, apiKeys.orgId))
      .leftJoin(projects, eq(projects.id, apiKeys.projectId))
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

    if (!row.projectJoinedId || row.projectDeletedAt !== null) {
      throw new UnauthorizedError('invalid API key');
    }
    if (requestedProjectId && requestedProjectId !== row.projectId) {
      throw new ForbiddenError(`API key is not scoped to project "${requestedProjectId}"`);
    }
    this.recordLastUsedAt(row.id, row.lastUsedAt, runBackgroundTask);

    return {
      organizationId: row.orgId,
      projectId: row.projectId,
      actor: {
        type: 'api_key',
        apiKeyId: row.id,
        apiKeyCapabilities: normalizeProjectApiKeyCapabilities(row.capabilities),
        apiKeyScope: {
          type: 'project',
          orgId: row.orgId,
          projectId: row.projectId,
        },
        accessState: 'active',
      },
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
