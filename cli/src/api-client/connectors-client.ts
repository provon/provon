import { BaseApiClient } from './base-client.js';

export class ConnectorsApiClient extends BaseApiClient {
  listProjectConnectors<T>(): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/integrations'));
  }

  updateProjectConnector<T>(kind: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('PUT', this.apiPath(`/integrations/${encodeURIComponent(kind)}`), {
      json: body,
    });
  }

  setProjectConnectorEnabled<T>(kind: string, enabled: boolean): Promise<T> {
    return this.requestJson<T>('PATCH', this.apiPath(`/integrations/${encodeURIComponent(kind)}`), {
      json: { enabled },
    });
  }

  deleteProjectConnector<T>(kind: string): Promise<T> {
    return this.requestJson<T>('DELETE', this.apiPath(`/integrations/${encodeURIComponent(kind)}`));
  }
}
