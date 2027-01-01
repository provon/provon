import type { OrganizationRequestContext, RequestContext } from '@provon/auth/request-context';

export class UnauthorizedError extends Error {
  readonly status = 401;
  constructor(message = 'unauthorized') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

export class ForbiddenError extends Error {
  readonly status = 403;
  constructor(message = 'forbidden') {
    super(message);
    this.name = 'ForbiddenError';
  }
}

export interface AuthResolver {
  resolve(
    request: Request,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext>;
  /**
   * Resolves a credential that is valid without a project target (an
   * organization-scoped API key). Implemented by credential resolvers; cookie
   * sessions and single-tenant resolvers can omit it.
   */
  resolveOrganization?(
    request: Request,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<OrganizationRequestContext>;
}

export class RejectUnauthenticatedAuthResolver implements AuthResolver {
  async resolve(): Promise<RequestContext> {
    throw new UnauthorizedError('authentication required');
  }
}

export class SingleTenantAuthResolver implements AuthResolver {
  constructor(private readonly project: { organizationId: string; projectId: string }) {}

  async resolve(_request: Request, requestedProjectId?: string): Promise<RequestContext> {
    if (requestedProjectId && requestedProjectId !== this.project.projectId) {
      throw new ForbiddenError(
        `project "${requestedProjectId}" is not available in single-tenant mode`,
      );
    }
    return {
      organizationId: this.project.organizationId,
      projectId: this.project.projectId,
      actor: { type: 'system' },
    };
  }
}

export function defaultAuthResolver(): AuthResolver {
  return new RejectUnauthenticatedAuthResolver();
}
