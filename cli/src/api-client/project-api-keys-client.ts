import { BaseApiClient } from './base-client.js';

export class ProjectApiKeysClient extends BaseApiClient {
  getProjectApiKeysView<T>(): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/api-keys'));
  }

  createProjectApiKey<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/api-keys'), { json: body });
  }

  renameProjectApiKey<T>(keyId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('PATCH', this.apiPath(`/api-keys/${encodeURIComponent(keyId)}`), {
      json: body,
    });
  }

  revokeProjectApiKey<T>(keyId: string): Promise<T> {
    return this.requestJson<T>('DELETE', this.apiPath(`/api-keys/${encodeURIComponent(keyId)}`));
  }

  createProjectApiKeyUsagePolicy<T>(keyId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(`/api-keys/${encodeURIComponent(keyId)}/usage-policies`),
      { json: body },
    );
  }

  updateProjectApiKeyUsagePolicy<T>(
    keyId: string,
    policyId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.requestJson<T>(
      'PATCH',
      this.apiPath(
        `/api-keys/${encodeURIComponent(keyId)}/usage-policies/${encodeURIComponent(policyId)}`,
      ),
      { json: body },
    );
  }

  deleteProjectApiKeyUsagePolicy<T>(keyId: string, policyId: string): Promise<T> {
    return this.requestJson<T>(
      'DELETE',
      this.apiPath(
        `/api-keys/${encodeURIComponent(keyId)}/usage-policies/${encodeURIComponent(policyId)}`,
      ),
    );
  }
}
