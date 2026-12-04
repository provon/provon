import { BaseApiClient, type Query } from './base-client.js';

export class GatewayApiClient extends BaseApiClient {
  getGatewayCapabilityMatrix<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/gateway/capability-matrix'), { query });
  }

  getGatewayProviderCatalog<T>(): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/gateway/providers'));
  }

  getGatewayModelSelectionManifest<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/gateway/model-selection'), { query });
  }

  listModelPrices<T>(): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/model-prices'));
  }

  matchModelPrice<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/model-price-matches'), { query });
  }

  listGatewayProviderKeys<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/gateway/provider-keys'), { query });
  }

  getGatewayProviderKey<T>(keyId: string, query: Query): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(`/gateway/provider-keys/${encodeURIComponent(keyId)}/capabilities`),
      { query },
    );
  }

  createGatewayProviderKey<T>(body: Record<string, unknown>): Promise<T> {
    const path = body.providerKind === 'custom' ? '/gateway/providers' : '/gateway/provider-keys';
    return this.requestJson<T>('POST', this.apiPath(path), { json: body });
  }

  testGatewayProviderConnection<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/gateway/providers/test-connection'), {
      json: body,
    });
  }

  updateGatewayProviderKey<T>(keyId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>(
      'PATCH',
      this.apiPath(`/gateway/provider-keys/${encodeURIComponent(keyId)}`),
      { json: body },
    );
  }

  deleteGatewayProviderKey<T>(keyId: string): Promise<T> {
    return this.requestJson<T>(
      'DELETE',
      this.apiPath(`/gateway/provider-keys/${encodeURIComponent(keyId)}`),
    );
  }

  upsertGatewayProviderKeyModelBinding<T>(
    keyId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(`/gateway/provider-keys/${encodeURIComponent(keyId)}/capabilities`),
      { json: body },
    );
  }

  deleteGatewayProviderKeyModelBinding<T>(keyId: string, bindingId: string): Promise<T> {
    return this.requestJson<T>(
      'DELETE',
      this.apiPath(
        `/gateway/provider-keys/${encodeURIComponent(keyId)}/capabilities/${encodeURIComponent(bindingId)}`,
      ),
    );
  }

  updateGatewayProviderKeyEnabled<T>(keyId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>(
      'PATCH',
      this.apiPath(`/gateway/provider-keys/${encodeURIComponent(keyId)}/enabled`),
      { json: body },
    );
  }

  reorderGatewayProviderKeys<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/gateway/provider-keys/reorder'), {
      json: body,
    });
  }

  getGatewaySettings<T>(): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/gateway/settings'));
  }

  updateGatewaySettings<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('PUT', this.apiPath('/gateway/settings'), { json: body });
  }

  deleteGatewaySettings<T>(): Promise<T> {
    return this.requestJson<T>('DELETE', this.apiPath('/gateway/settings'));
  }

  updateGatewayModelPolicies<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/gateway/model-policies'), { json: body });
  }

  updateGatewayAutoRouter<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/gateway/auto-router'), { json: body });
  }

  getGatewayGuardrails<T>(): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/gateway/guardrails'));
  }

  updateGatewayGuardrails<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('PUT', this.apiPath('/gateway/guardrails'), { json: body });
  }

  dryRunGatewayGuardrails<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/gateway/guardrails/dry-run'), { json: body });
  }

  updateGatewayObservability<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/gateway/observability'), { json: body });
  }

  pauseGateway<T>(): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/gateway/pause'), { json: {} });
  }

  resumeGateway<T>(): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/gateway/resume'), { json: {} });
  }
}
