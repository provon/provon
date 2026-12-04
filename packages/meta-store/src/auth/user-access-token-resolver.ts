import type { AuthDb } from '../db/scopes.js';
import { extractBearerAccessToken, type OAuthGrantStore } from '@provon/auth/oauth/grant-store';
import { sha256Base64Url } from '@provon/auth/crypto/material';
import { ForbiddenError, UnauthorizedError } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { resolveSessionRequestContext } from '@provon/tenancy/session-context';
import type { SessionUser } from '@provon/tenancy/session-user';

import { loadWorkspaceSessionStateForUser } from '../workspace/summary-store.js';

export class DrizzleUserAccessTokenResolver {
  /**
   * Minute buckets per grant that already scheduled a last-used write. Entries
   * expire implicitly on the next minute boundary and the map is capped so a
   * long-lived process cannot accumulate one key per rotated grant forever.
   */
  private readonly lastUsedAtWriteBuckets = new Map<string, number>();
  private readonly lastUsedAtWriteBucketLimit = 10_000;

  constructor(
    private readonly db: AuthDb,
    private readonly store: Pick<OAuthGrantStore, 'resolveAccessToken' | 'recordGrantUsed'>,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * Resolves a user access token to the same session identity a browser cookie
   * carries. Native clients authorized through the CLI act as the user, so the
   * workspace-scoped services can authorize them without a cookie.
   */
  async resolveSessionUser(
    accessToken: string | null | undefined,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<SessionUser> {
    if (!accessToken) throw new UnauthorizedError('missing user access token');

    const owner = await this.store.resolveAccessToken({
      accessTokenHash: await sha256Base64Url(accessToken),
      now: this.now(),
    });
    if (!owner) throw new UnauthorizedError('invalid or expired user access token');
    this.recordLastUsedAt(owner.grantId, runBackgroundTask);

    const workspace = await loadWorkspaceSessionStateForUser(this.db, owner.userId);
    if (!workspace) throw new UnauthorizedError('user account is not available');

    return {
      id: owner.userId,
      email: owner.email,
      name: owner.name,
      image: owner.image,
      canCreateOrganizations: true,
      organizations: workspace.organizations,
    };
  }

  async resolveAccessToken(
    accessToken: string | null | undefined,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext> {
    const user = await this.resolveSessionUser(accessToken, runBackgroundTask);
    const context = resolveSessionRequestContext(user, requestedProjectId);
    if (!context) {
      throw new ForbiddenError('project is not available for user access token');
    }
    return context;
  }

  private recordLastUsedAt(
    grantId: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): void {
    const now = this.now();
    const bucket = Math.floor(now / 60_000);
    if (this.lastUsedAtWriteBuckets.get(grantId) === bucket) return;
    if (this.lastUsedAtWriteBuckets.size >= this.lastUsedAtWriteBucketLimit) {
      const oldestGrantId = this.lastUsedAtWriteBuckets.keys().next().value;
      if (oldestGrantId !== undefined) this.lastUsedAtWriteBuckets.delete(oldestGrantId);
    }
    this.lastUsedAtWriteBuckets.set(grantId, bucket);
    const task = this.store.recordGrantUsed({ grantId, now }).catch(() => {
      if (this.lastUsedAtWriteBuckets.get(grantId) === bucket) {
        this.lastUsedAtWriteBuckets.delete(grantId);
      }
    });
    if (runBackgroundTask) {
      runBackgroundTask(task);
      return;
    }
    void task;
  }
}

/**
 * Resolves a `Bearer uat_…` request into its workspace session user. API-key
 * bearers return undefined so API keys keep the capability-checked routes.
 */
export class DrizzleUserAccessSessionUserResolver {
  constructor(private readonly tokens: DrizzleUserAccessTokenResolver) {}

  async resolveUser(request: Request): Promise<SessionUser | undefined> {
    const token = extractBearerAccessToken(request.headers.get('authorization'));
    if (!token) return undefined;
    try {
      return await this.tokens.resolveSessionUser(token);
    } catch {
      return undefined;
    }
  }
}
