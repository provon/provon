import { extractBearerApiKey } from '@provon/auth/credentials/api-key';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';

export interface ProjectApiKeySecretResolver {
  resolveSecretKey(
    secretKey: string | null,
    requestedProjectId?: string,
    runBackgroundTask?: (task: Promise<void>) => void,
  ): Promise<RequestContext>;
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
}
