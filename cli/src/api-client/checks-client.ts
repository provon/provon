import { BaseApiClient, type Query } from './base-client.js';

export class ChecksApiClient extends BaseApiClient {
  listFindings<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/checks/findings'), { query });
  }

  getFinding<T>(findingId: string): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(`/checks/findings/${encodeURIComponent(findingId)}`),
    );
  }

  updateFinding<T>(findingId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>(
      'PATCH',
      this.apiPath(`/checks/findings/${encodeURIComponent(findingId)}`),
      { json: body },
    );
  }

  startFindingHandoff<T>(
    findingId: string,
    body: { provider: string; destination?: Record<string, string> },
  ): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(`/checks/findings/${encodeURIComponent(findingId)}/handoffs`),
      { json: body },
    );
  }

  listFindingWorkItems<T>(findingId: string): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(`/checks/findings/${encodeURIComponent(findingId)}/work-items`),
    );
  }

  getFindingWorkItem<T>(findingId: string, workItemId: string): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(
        `/checks/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}`,
      ),
    );
  }

  getCheckRule<T>(ruleId: string): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath(`/checks/rules/${encodeURIComponent(ruleId)}`));
  }

  syncFindingWorkItem<T>(findingId: string, workItemId: string): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(
        `/checks/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}/sync`,
      ),
      { json: {} },
    );
  }

  retryFindingHandoff<T>(findingId: string, handoffId: string): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(
        `/checks/findings/${encodeURIComponent(findingId)}/handoffs/${encodeURIComponent(handoffId)}/retry`,
      ),
      { json: {} },
    );
  }

  replaceFindingWorkItem<T>(
    findingId: string,
    workItemId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(
        `/checks/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}/replacements`,
      ),
      { json: body },
    );
  }

  abandonFindingHandoff<T>(findingId: string, handoffId: string): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(
        `/checks/findings/${encodeURIComponent(findingId)}/handoffs/${encodeURIComponent(handoffId)}/abandon`,
      ),
      { json: {} },
    );
  }

  discoverLatestFindings<T>(): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/checks/findings/discover'), {
      json: {},
    });
  }

  getCheckRun<T>(conversationId: string, revision: string): Promise<T> {
    return this.requestJson(
      'GET',
      this.apiPath(`/checks/analysis-runs/${encodeURIComponent(conversationId)}`),
      { query: { revision } },
    );
  }

  enqueueCheckAnalysisForConversation<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/checks/analysis-runs'), { json: body });
  }

  listCheckRules<T>(): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/checks/rules'));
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

  enqueueCheckRuleBackfill<T>(ruleId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(`/checks/rules/${encodeURIComponent(ruleId)}/backfill-requests`),
      { json: body },
    );
  }
}
