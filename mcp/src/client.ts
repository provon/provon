import type { ProvonMcpConfig } from './config.js';

/** The stored trace summary shape returned by `GET /v1/projects/:projectId/traces`. */
export interface TraceSummaryRow {
  trace_id: string;
  root_span_name: string;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  span_count: number;
  error_span_count: number;
  status: string;
  conversation_id: string | null;
  user_id: string | null;
  models: string[];
  providers: string[];
  total_tokens: number;
  total_cost_usd: number;
  input_preview: string | null;
  output_preview: string | null;
}

export interface TraceOverviewRow {
  summary: {
    traceId: string;
    rootSpanId: string | null;
    rootSpanName: string | null;
    startMs: number;
    endMs: number;
    durationMs: number;
    spanCount: number;
    errorSpanCount: number;
    totalCostUsd: number | null;
    environment: string | null;
    modelId: string | null;
    providerName: string | null;
    userId: string | null;
    conversationId: string | null;
  } | null;
  spanSummaries: Array<{
    spanId: string;
    parentSpanId: string | null;
    name: string;
    kind: string;
    startMs: number;
    endMs: number;
    status: unknown;
    totalCostUsd: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    modelId: string | null;
    providerName: string | null;
  }>;
  hasMoreSpans?: boolean;
}

export interface FindingOccurrenceRow {
  conversationId: string;
  latestTraceId: string | null;
  detectionTimestamps: number[];
  trimmedDetectionCount: number;
}

/** The list shape returned by `GET /v1/projects/:projectId/diagnostics/findings`. */
export interface FindingListItemRow {
  id: string;
  title: string;
  summary: string | null;
  severity: string;
  diagnosticScore: number;
  diagnosticConfidence: number;
  categoryKey: string;
  reviewStatus: string;
  resolutionStatus: string;
  admissionSource: string;
  rootCauseSummary: string | null;
  suggestedFix: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  conversationOccurrences: FindingOccurrenceRow[];
}

/** The detail shape returned by `GET /v1/projects/:projectId/diagnostics/findings/:findingId`. */
export interface FindingRow extends FindingListItemRow {
  evidence: unknown[];
  metadata: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface SearchTracesInput {
  query?: string;
  limit: number;
  range?: string;
  statuses?: readonly string[];
}

export interface ListFindingsInput {
  query?: string;
  limit: number;
  severities?: readonly string[];
  trackers?: readonly string[];
  reviewStatus?: string;
  resolutionStatus?: string;
}

export interface ProvonClient {
  searchTraces(input: SearchTracesInput): Promise<TraceSummaryRow[]>;
  getTrace(traceId: string, spanLimit: number): Promise<TraceOverviewRow | null>;
  listFindings(input: ListFindingsInput): Promise<FindingListItemRow[]>;
  getFinding(findingId: string): Promise<FindingRow | null>;
}

export class ProvonApiError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message);
    this.name = 'ProvonApiError';
    this.status = options.status;
    this.code = options.code;
  }
}

const TRACE_SEARCH_TYPES = [
  'trace-id',
  'span-id',
  'user-id',
  'conversation-id',
  'span-name',
  'operation-name',
  'content',
  'input',
  'output',
].join(',');

export function createProvonClient(
  config: ProvonMcpConfig,
  fetchImpl: typeof fetch = fetch,
): ProvonClient {
  let projectIdPromise: Promise<string> | undefined;

  async function request<T>(
    path: string,
    query: Record<string, string | undefined> = {},
    options: { notFoundAsNull?: boolean } = {},
  ): Promise<T | null> {
    const url = new URL(`${config.apiUrl}${path}`);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') url.searchParams.set(key, value);
    }

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (error) {
      throw new ProvonApiError(requestFailureMessage(error, config));
    }

    const text = await response.text();
    if (response.status === 404 && options.notFoundAsNull) return null;

    const body = parseJson(text);
    if (!response.ok) {
      const error = apiError(body);
      throw new ProvonApiError(error.message ?? `Provon API returned ${response.status}.`, {
        status: response.status,
        ...(error.code ? { code: error.code } : {}),
      });
    }
    if (body instanceof InvalidJson) {
      throw new ProvonApiError('Provon API returned invalid JSON.', { status: response.status });
    }
    return body as T;
  }

  async function requestProject<T>(
    suffix: string,
    query: Record<string, string | undefined> = {},
    options: { notFoundAsNull?: boolean } = {},
  ): Promise<T | null> {
    const projectId = await resolveProjectId();
    return request<T>(`/v1/projects/${encodeURIComponent(projectId)}${suffix}`, query, options);
  }

  async function resolveProjectId(): Promise<string> {
    if (config.projectId) return config.projectId;
    projectIdPromise ??= discoverProjectId().catch((error: unknown) => {
      projectIdPromise = undefined;
      throw error;
    });
    return projectIdPromise;
  }

  async function discoverProjectId(): Promise<string> {
    const projects = await request<Array<{ id?: unknown }>>('/v1/projects');
    if (!Array.isArray(projects) || projects.length === 0) {
      throw new ProvonApiError('The API key is not attached to a project. Set PROVON_PROJECT_ID.');
    }
    if (projects.length > 1) {
      throw new ProvonApiError('The API key can access multiple projects. Set PROVON_PROJECT_ID.');
    }
    const projectId = stringField(projects[0]?.['id']);
    if (!projectId) {
      throw new ProvonApiError('Provon did not return a project id. Set PROVON_PROJECT_ID.');
    }
    return projectId;
  }

  return {
    async searchTraces(input) {
      const page = await requestProject<{ traces: TraceSummaryRow[] }>('/traces', {
        ...(input.query ? { query: input.query, searchType: TRACE_SEARCH_TYPES } : {}),
        limit: String(input.limit),
        ...(input.range ? { range: input.range } : {}),
        ...(input.statuses && input.statuses.length > 0 ? { level: input.statuses.join(',') } : {}),
      });
      return page?.traces ?? [];
    },

    async getTrace(traceId, spanLimit) {
      return requestProject<TraceOverviewRow>(
        `/traces/${encodeURIComponent(traceId)}`,
        { limit: String(spanLimit) },
        { notFoundAsNull: true },
      );
    },

    async listFindings(input) {
      const page = await requestProject<{ findings: FindingListItemRow[] }>(
        '/diagnostics/findings',
        {
          ...(input.query ? { search: input.query } : {}),
          limit: String(input.limit),
          ...(input.severities && input.severities.length > 0
            ? { severity: input.severities.join(',') }
            : {}),
          ...(input.trackers && input.trackers.length > 0
            ? { tracker: input.trackers.join(',') }
            : {}),
          ...(input.reviewStatus ? { reviewStatus: input.reviewStatus } : {}),
          ...(input.resolutionStatus ? { resolutionStatus: input.resolutionStatus } : {}),
        },
      );
      return page?.findings ?? [];
    },

    async getFinding(findingId) {
      return requestProject<FindingRow>(
        `/diagnostics/findings/${encodeURIComponent(findingId)}`,
        {},
        { notFoundAsNull: true },
      );
    },
  };
}

class InvalidJson {}

function parseJson(text: string): unknown | InvalidJson {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return new InvalidJson();
  }
}

function apiError(body: unknown): { code?: string; message?: string } {
  if (!body || typeof body !== 'object' || body instanceof InvalidJson) return {};
  const record = body as Record<string, unknown>;
  const nested = record['error'];
  const source =
    nested && typeof nested === 'object' ? (nested as Record<string, unknown>) : record;
  return {
    code: stringField(source['code']) ?? stringField(record['error']),
    message: stringField(source['message']) ?? stringField(record['error']),
  };
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function requestFailureMessage(error: unknown, config: ProvonMcpConfig): string {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return `Provon did not respond within ${config.timeoutMs}ms.`;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return `Could not reach Provon at ${config.apiUrl}: ${detail}`;
}
