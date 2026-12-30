import { BaseApiClient } from './base-client.js';

export class ChecksApiClient extends BaseApiClient {
  getCheckContext<T>(): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/checks/context'));
  }

  /**
   * Patches a check rule through the unified Rules API. The body uses the
   * check patch shape (`status` and/or `configuration`); the response is
   * `{ revision, rule }`.
   */
  updateCheckRule<T>(ruleId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('PATCH', this.apiPath(`/rules/${encodeURIComponent(ruleId)}`), {
      json: body,
    });
  }
}
