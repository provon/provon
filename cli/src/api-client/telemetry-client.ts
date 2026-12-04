import { BaseApiClient, type Query } from './base-client.js';

export class TelemetryApiClient extends BaseApiClient {
  listTraces<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/traces'), { query });
  }

  listTraceStats<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/traces/stats'), { query });
  }

  listConversations<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/conversations'), { query });
  }

  listConversationTraces<T>(conversationId: string, query: Query): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(`/conversations/${encodeURIComponent(conversationId)}/traces`),
      { query },
    );
  }

  listObservedUsers<T>(query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath('/observed-users'), { query });
  }

  getSpan<T>(traceId: string, spanId: string): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(`/traces/${encodeURIComponent(traceId)}/spans/${encodeURIComponent(spanId)}`),
    );
  }

  listTraceSpans<T>(traceId: string, query?: Query): Promise<T> {
    return this.requestJson<T>(
      'GET',
      this.apiPath(`/traces/${encodeURIComponent(traceId)}/spans`),
      { query },
    );
  }

  getTraceOverview<T>(traceId: string, query: Query): Promise<T> {
    return this.requestJson<T>('GET', this.apiPath(`/traces/${encodeURIComponent(traceId)}`), {
      query,
    });
  }

  uploadOtlpTraces<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', this.otlpTracesUrl, { json: body });
  }
}
