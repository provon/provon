import { BaseApiClient, type Query } from './base-client.js';

export class DiagnosticsApiClient extends BaseApiClient {
  listFindings<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/diagnostics/findings'), { query });
  }

  getFinding<T>(findingId: string): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(`/diagnostics/findings/${encodeURIComponent(findingId)}`),
    );
  }

  updateFinding<T>(findingId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>(
      'PATCH',
      this.apiPath(`/diagnostics/findings/${encodeURIComponent(findingId)}`),
      { json: body },
    );
  }

  startFindingHandoff<T>(
    findingId: string,
    body: { provider: string; destination?: Record<string, string> },
  ): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(`/diagnostics/findings/${encodeURIComponent(findingId)}/handoffs`),
      { json: body },
    );
  }

  listFindingWorkItems<T>(findingId: string): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(`/diagnostics/findings/${encodeURIComponent(findingId)}/work-items`),
    );
  }

  getFindingWorkItem<T>(findingId: string, workItemId: string): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(
        `/diagnostics/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}`,
      ),
    );
  }

  getDiagnosticRule<T>(ruleId: string): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(`/diagnostics/rules/${encodeURIComponent(ruleId)}`),
    );
  }

  syncFindingWorkItem<T>(findingId: string, workItemId: string): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(
        `/diagnostics/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}/sync`,
      ),
      { json: {} },
    );
  }

  retryFindingHandoff<T>(findingId: string, handoffId: string): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(
        `/diagnostics/findings/${encodeURIComponent(findingId)}/handoffs/${encodeURIComponent(handoffId)}/retry`,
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
        `/diagnostics/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}/replacements`,
      ),
      { json: body },
    );
  }

  abandonFindingHandoff<T>(findingId: string, handoffId: string): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(
        `/diagnostics/findings/${encodeURIComponent(findingId)}/handoffs/${encodeURIComponent(handoffId)}/abandon`,
      ),
      { json: {} },
    );
  }

  discoverLatestFindings<T>(): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/diagnostics/findings/discover'), {
      json: {},
    });
  }

  getDiagnosticRun<T>(conversationId: string, revision: string): Promise<T> {
    return this.requestJson(
      'GET',
      this.apiPath(`/diagnostics/analysis-runs/${encodeURIComponent(conversationId)}`),
      { query: { revision } },
    );
  }

  enqueueDiagnosticAnalysisForConversation<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.apiPath('/diagnostics/analysis-runs'), { json: body });
  }

  listDiagnosticRules<T>(): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/diagnostics/rules'));
  }

  /**
   * Patches a diagnosis rule through the unified Rules API. The body uses the
   * diagnosis patch shape (`status` and/or `configuration`); the response is
   * `{ revision, rule }`.
   */
  updateDiagnosticRule<T>(ruleId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('PATCH', this.apiPath(`/rules/${encodeURIComponent(ruleId)}`), {
      json: body,
    });
  }

  enqueueDiagnosticRuleBackfill<T>(ruleId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>(
      'POST',
      this.apiPath(`/diagnostics/rules/${encodeURIComponent(ruleId)}/backfill-requests`),
      { json: body },
    );
  }
}
