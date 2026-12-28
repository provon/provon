import { BaseApiClient } from './base-client.js';

export class MemoryApiClient extends BaseApiClient {
  reconcile<T>(body: { apply?: boolean; sinceMs?: number }): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/memories/reconcile'), { json: body });
  }
}
