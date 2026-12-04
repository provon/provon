import type { SessionUser } from '@provon/tenancy/session-user';
import { hasBearerAuthorization } from '../http/request/authorization.js';
import type { SessionUserResolver } from '../session/route-options.js';

/**
 * Resolves the authenticated browser session without binding it to a project.
 *
 * Unlike the project-scoped `AuthResolver`, this never requires a project
 * context: workspace routes (and first-run provisioning in particular) run for
 * a user who has no organization or project yet.
 */
export interface WorkspaceUserIdentityResolver {
  resolveUser(request: Request): Promise<SessionUser | undefined>;
}

/**
 * Resolves an incoming request into a workspace {@link SessionUser}.
 *
 * Cookie sessions come from the session provider, which already materializes
 * the full workspace membership graph per request. User-access bearer tokens
 * authorized through the CLI resolve to the same identity so workspace-scoped
 * management routes work outside the browser; API-key bearers stay on the
 * capability-checked project routes and resolve to undefined here.
 */
export class WorkspaceSessionUserResolver implements SessionUserResolver {
  constructor(
    private readonly authenticator: WorkspaceUserIdentityResolver,
    private readonly bearerAuthenticator?: WorkspaceUserIdentityResolver,
  ) {}

  async resolve(request: Request): Promise<SessionUser | undefined> {
    try {
      if (hasBearerAuthorization(request)) {
        return this.bearerAuthenticator
          ? await this.bearerAuthenticator.resolveUser(request)
          : undefined;
      }
      return await this.authenticator.resolveUser(request);
    } catch {
      return undefined;
    }
  }
}
