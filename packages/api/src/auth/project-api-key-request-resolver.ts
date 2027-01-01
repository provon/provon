import { extractBearerApiKey } from '@provon/auth/credentials/api-key';
import { UnauthorizedError, type AuthResolver } from '@provon/auth/resolver';
import type { OrganizationRequestContext, RequestContext } from '@provon/auth/request-context';

export interface ProjectApiKeySecretResolver {
  resolveSecretKey(
    secretKey: string | null,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext>;
  resolveOrganizationSecretKey?(
    secretKey: string | null,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<OrganizationRequestContext>;
}

export class ProjectApiKeyRequestResolver implements AuthResolver {
  constructor(private readonly secretResolver: ProjectApiKeySecretResolver) {}

  resolve(
    request: Request,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext> {
    return this.secretResolver.resolveSecretKey(
      extractBearerApiKey(request.headers.get('authorization')),
      requestedProjectId,
      runBackgroundTask,
    );
  }

  resolveOrganization(
    request: Request,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<OrganizationRequestContext> {
    if (!this.secretResolver.resolveOrganizationSecretKey) {
      return Promise.reject(
        new UnauthorizedError('organization-scoped API key resolution is not configured'),
      );
    }
    return this.secretResolver.resolveOrganizationSecretKey(
      extractBearerApiKey(request.headers.get('authorization')),
      runBackgroundTask,
    );
  }
}
