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
 * Resolves an incoming request into a workspace {@link SessionUser} using the
 * browser cookie session.
 *
 * The session provider already materializes the full workspace membership graph
 * per request (the AuthJS JWT callback reloads it from the metadata database),
 * so this resolver returns that snapshot directly instead of re-querying
 * account settings and organization/project lists on every workspace route.
 */
export class WorkspaceSessionUserResolver implements SessionUserResolver {
  constructor(private readonly authenticator: WorkspaceUserIdentityResolver) {}

  async resolve(request: Request): Promise<SessionUser | undefined> {
    try {
      if (hasBearerAuthorization(request)) return undefined;
      return await this.authenticator.resolveUser(request);
    } catch {
      return undefined;
    }
  }
}
