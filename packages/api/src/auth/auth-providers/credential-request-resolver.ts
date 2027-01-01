import { extractBearerApiKey } from '@provon/auth/credentials/api-key';
import { extractBearerAccessToken } from '@provon/auth/oauth/grant-store';
import { UnauthorizedError, type AuthResolver } from '@provon/auth/resolver';
import type { OrganizationRequestContext, RequestContext } from '@provon/auth/request-context';
import type { ProjectApiKeySecretResolver } from '../project-api-key-request-resolver.js';

export interface UserAccessTokenResolver {
  resolveAccessToken(
    accessToken: string | null,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext>;
}

export class RequestCredentialAuthResolver implements AuthResolver {
  constructor(
    private readonly apiKeys: ProjectApiKeySecretResolver,
    private readonly userAccessTokens: UserAccessTokenResolver,
  ) {}

  resolve(
    request: Request,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext> {
    const authorization = request.headers.get('authorization');
    const userAccessToken = extractBearerAccessToken(authorization);
    if (userAccessToken) {
      return this.userAccessTokens.resolveAccessToken(
        userAccessToken,
        requestedProjectId,
        runBackgroundTask,
      );
    }

    const apiKey = extractBearerApiKey(authorization);
    if (apiKey) {
      return this.apiKeys.resolveSecretKey(apiKey, requestedProjectId, runBackgroundTask);
    }

    throw new UnauthorizedError('unsupported bearer credential');
  }

  resolveOrganization(
    request: Request,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<OrganizationRequestContext> {
    const apiKey = extractBearerApiKey(request.headers.get('authorization'));
    if (apiKey && this.apiKeys.resolveOrganizationSecretKey) {
      return this.apiKeys.resolveOrganizationSecretKey(apiKey, runBackgroundTask);
    }
    return Promise.reject(
      new UnauthorizedError('organization-scoped resolution requires a Provon API key'),
    );
  }
}
