import { ForbiddenError, UnauthorizedError, type AuthResolver } from '@provon/auth/resolver';
import type { OrganizationRequestContext, RequestContext } from '@provon/auth/request-context';
import type { SessionUser } from '@provon/tenancy/session-user';
import { resolveSessionRequestContext } from '@provon/tenancy/session-context';
import { hasBearerAuthorization } from '../http/request/authorization.js';
import {
  resolveWorkspaceSession,
  type WorkspaceSessionProvider,
} from './workspace-session-provider.js';

/**
 * Resolves browser cookie sessions into a project-scoped request context.
 *
 * This resolver is intended for the workbench UI: it reads the encrypted session
 * cookie, validates it against the session provider, and materializes the
 * workspace membership graph into a {@link RequestContext}.
 */
export class CookieSessionAuthResolver implements AuthResolver {
  constructor(private readonly sessions: WorkspaceSessionProvider) {}

  async resolve(request: Request, requestedProjectId?: string): Promise<RequestContext> {
    const user = await this.resolveUser(request);
    if (!user?.id) throw new UnauthorizedError('workspace session required');

    const requestContext = resolveSessionRequestContext(user, requestedProjectId);
    if (!requestContext) {
      throw new ForbiddenError('project is not available for workspace session');
    }
    return requestContext;
  }

  async resolveUser(request: Request): Promise<SessionUser | undefined> {
    const { session } = await resolveWorkspaceSession(this.sessions, request);
    return session?.user as SessionUser | undefined;
  }
}

/**
 * Resolves Bearer token credentials (API keys and user access tokens) into a
 * project-scoped request context.
 *
 * This resolver delegates to a credential resolver after validating that the
 * request actually carries a Bearer authorization header.
 */
export class BearerTokenAuthResolver implements AuthResolver {
  constructor(private readonly credentials: AuthResolver) {}

  async resolve(
    request: Request,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext> {
    if (!hasBearerAuthorization(request)) {
      throw new UnauthorizedError('Bearer token required');
    }
    return this.credentials.resolve(request, requestedProjectId, runBackgroundTask);
  }

  async resolveOrganization(
    request: Request,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<OrganizationRequestContext> {
    if (!hasBearerAuthorization(request)) {
      throw new UnauthorizedError('Bearer token required');
    }
    if (!this.credentials.resolveOrganization) {
      throw new UnauthorizedError('organization-scoped resolution is not configured');
    }
    return this.credentials.resolveOrganization(request, runBackgroundTask);
  }
}

/**
 * Routes authentication to the appropriate resolver based on the request's
 * authorization scheme.
 *
 * - Bearer tokens are handled by the credential resolver.
 * - Everything else is treated as a browser cookie session.
 */
export class AuthenticationRouter implements AuthResolver {
  constructor(
    private readonly bearerAuthenticator: AuthResolver | undefined,
    private readonly cookieAuthenticator: AuthResolver,
  ) {}

  async resolve(
    request: Request,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext> {
    if (hasBearerAuthorization(request)) {
      if (!this.bearerAuthenticator) {
        throw new UnauthorizedError('Bearer authentication is not configured');
      }
      return this.bearerAuthenticator.resolve(request, requestedProjectId, runBackgroundTask);
    }
    return this.cookieAuthenticator.resolve(request, requestedProjectId, runBackgroundTask);
  }

  async resolveOrganization(
    request: Request,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<OrganizationRequestContext> {
    if (!hasBearerAuthorization(request)) {
      throw new UnauthorizedError('API key authentication is required for public API requests');
    }
    if (!this.bearerAuthenticator?.resolveOrganization) {
      throw new UnauthorizedError('organization-scoped resolution is not configured');
    }
    return this.bearerAuthenticator.resolveOrganization(request, runBackgroundTask);
  }
}
