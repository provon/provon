import { BaseApiClient } from './base-client.js';

export class GuidesApiClient extends BaseApiClient {
  getGuidesContext<T>(): Promise<T> {
    const path =
      this.resolvedCredentialType === 'project_api_key'
        ? '/v1/guides/context'
        : this.organizationApiPath('/guides/context');
    return this.requestJson<T>('GET', path);
  }
}
