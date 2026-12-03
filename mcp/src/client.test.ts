import { describe, expect, it } from 'vitest';
import {
  ProvonApiError,
  createProvonClient,
  type FindingListItemRow,
  type TraceSummaryRow,
} from './client.js';
import type { ProvonMcpConfig } from './config.js';

const config: ProvonMcpConfig = {
  apiUrl: 'https://provon.test',
  apiKey: 'sk_test',
  projectId: 'prj_1',
  timeoutMs: 1_000,
};

const traceRow: TraceSummaryRow = {
  trace_id: 'trc_1',
  root_span_name: 'checkout',
  started_at: 1,
  finished_at: 2,
  duration_ms: 1,
  span_count: 3,
  error_span_count: 1,
  status: 'error',
  conversation_id: 'cnv_1',
  user_id: 'usr_1',
  models: ['gpt-5'],
  providers: ['openai'],
  total_tokens: 42,
  total_cost_usd: 0.01,
  input_preview: 'input',
  output_preview: 'output',
};

const findingRow: FindingListItemRow = {
  id: 'fnd_1',
  title: 'Missing verification',
  summary: 'The agent answered without checking the order.',
  severity: 'high',
  diagnosticScore: 0.9,
  diagnosticConfidence: 0.8,
  categoryKey: 'missing-verification',
  reviewStatus: 'unreviewed',
  resolutionStatus: 'unresolved',
  admissionSource: 'model',
  rootCauseSummary: 'No verification step.',
  suggestedFix: 'Verify the order before answering.',
  firstSeenAt: 1,
  lastSeenAt: 2,
  conversationOccurrences: [],
};

describe('createProvonClient', () => {
  it('searches traces with the expected URL, query, and authorization header', async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ traces: [traceRow] }));
    const client = createProvonClient(config, fetchImpl);

    const rows = await client.searchTraces({
      query: 'checkout',
      limit: 5,
      range: '24h',
      statuses: ['error'],
    });

    expect(rows).toEqual([traceRow]);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url.origin + url.pathname).toBe('https://provon.test/v1/projects/prj_1/traces');
    expect(url.searchParams.get('query')).toBe('checkout');
    expect(url.searchParams.get('searchType')).toContain('content');
    expect(url.searchParams.get('range')).toBe('24h');
    expect(url.searchParams.get('level')).toBe('error');
    expect(url.searchParams.get('limit')).toBe('5');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk_test');
  });

  it('discovers the project id when it is not configured', async () => {
    const calls: URL[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      calls.push(url);
      return url.pathname === '/v1/projects'
        ? jsonResponse([{ id: 'prj_1' }])
        : jsonResponse({ traces: [traceRow] });
    }) as typeof fetch;
    const client = createProvonClient({ ...config, projectId: null }, fetchImpl);

    await client.searchTraces({ limit: 5 });

    expect(calls.map((url) => url.pathname)).toEqual(['/v1/projects', '/v1/projects/prj_1/traces']);
  });

  it('requires an explicit project id when the key can access several projects', async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse([{ id: 'prj_1' }, { id: 'prj_2' }]));
    const client = createProvonClient({ ...config, projectId: null }, fetchImpl);

    await expect(client.searchTraces({ limit: 5 })).rejects.toThrow('Set PROVON_PROJECT_ID.');
  });

  it('maps Finding filters to the diagnostics query names', async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ findings: [findingRow] }));
    const client = createProvonClient(config, fetchImpl);

    const rows = await client.listFindings({
      query: 'order',
      limit: 10,
      severities: ['high', 'critical'],
      trackers: ['github'],
      reviewStatus: 'unreviewed',
      resolutionStatus: 'unresolved',
    });

    expect(rows).toEqual([findingRow]);
    const { url } = calls[0]!;
    expect(url.origin + url.pathname).toBe(
      'https://provon.test/v1/projects/prj_1/diagnostics/findings',
    );
    expect(url.searchParams.get('search')).toBe('order');
    expect(url.searchParams.get('severity')).toBe('high,critical');
    expect(url.searchParams.get('tracker')).toBe('github');
    expect(url.searchParams.get('reviewStatus')).toBe('unreviewed');
    expect(url.searchParams.get('resolutionStatus')).toBe('unresolved');
    expect(url.searchParams.get('limit')).toBe('10');
  });

  it('returns null when a trace is missing', async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ error: 'not found' }, 404));
    const client = createProvonClient(config, fetchImpl);
    expect(await client.getTrace('trc_missing', 100)).toBeNull();
  });

  it('returns null when a Finding is missing', async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ error: 'not found' }, 404));
    const client = createProvonClient(config, fetchImpl);
    expect(await client.getFinding('fnd_missing')).toBeNull();
  });

  it('surfaces API error codes and messages', async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({ error: { code: 'FORBIDDEN', message: 'nope' } }, 403),
    );
    const client = createProvonClient(config, fetchImpl);

    await expect(client.searchTraces({ limit: 20 })).rejects.toMatchObject({
      name: 'ProvonApiError',
      status: 403,
      code: 'FORBIDDEN',
      message: 'nope',
    });
    await expect(client.searchTraces({ limit: 20 })).rejects.toBeInstanceOf(ProvonApiError);
  });
});

function fakeFetch(handler: () => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: Array<{ url: URL; init?: RequestInit }>;
} {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), ...(init ? { init } : {}) });
    return handler();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
