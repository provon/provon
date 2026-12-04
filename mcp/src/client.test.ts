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

function findingRow(): FindingListItemRow {
  return {
    id: 'fnd_1',
    title: 'Missing verification',
    summary: 'The agent answered without checking the order.',
    severity: 'high',
    diagnosticScore: 0.9,
    diagnosticConfidence: 0.8,
    categoryKey: 'missing-verification',
    categoryLabel: 'Missing verification',
    stage: 'verification',
    reviewStatus: 'unreviewed',
    resolutionStatus: 'unresolved',
    dismissalReason: null,
    admissionSource: 'model',
    rootCauseSummary: 'No verification step.',
    suggestedFix: 'Verify the order before answering.',
    firstSeenAt: 1,
    lastSeenAt: 2,
    conversationOccurrences: [],
    causalRelations: [],
    handoff: null,
    workItem: null,
  };
}

describe('createProvonClient', () => {
  it('searches traces with the expected URL, query, and authorization header', async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse({
        traces: [traceRow],
        pagination: { limit: 5, nextCursor: 'cursor-1' },
      }),
    );
    const client = createProvonClient(config, fetchImpl);

    const page = await client.searchTraces({
      query: 'checkout',
      limit: 5,
      range: '24h',
      statuses: ['error'],
    });

    expect(page).toEqual({ traces: [traceRow], nextCursor: 'cursor-1' });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url.origin + url.pathname).toBe('https://provon.test/v1/projects/prj_1/traces');
    expect(url.searchParams.get('query')).toBe('checkout');
    expect(url.searchParams.get('searchType')).toContain('content');
    expect(url.searchParams.get('range')).toBe('24h');
    expect(url.searchParams.get('level')).toBe('error');
    expect(url.searchParams.get('limit')).toBe('5');
    expect(url.searchParams.get('filter')).toBeNull();
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk_test');
  });

  it('maps issue, environment, model, and cursor filters onto trace queries', async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse({ traces: [], pagination: { limit: 10, nextCursor: null } }),
    );
    const client = createProvonClient(config, fetchImpl);

    const page = await client.searchTraces({
      limit: 10,
      range: '7d',
      cursor: 'cursor-token',
      issue: 'errors',
      environments: ['production'],
      models: ['gpt-5'],
    });

    expect(page.nextCursor).toBeNull();
    const { url } = calls[0]!;
    expect(url.searchParams.get('issue')).toBe('errors');
    expect(url.searchParams.get('cursor')).toBe('cursor-token');
    expect(JSON.parse(url.searchParams.get('filter') ?? '[]')).toEqual([
      {
        type: 'arrayOptions',
        column: 'environments',
        operator: 'any of',
        value: ['production'],
      },
      { type: 'arrayOptions', column: 'models', operator: 'any of', value: ['gpt-5'] },
    ]);
  });

  it('discovers the project id when it is not configured', async () => {
    const calls: URL[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      calls.push(url);
      return url.pathname === '/v1/projects'
        ? jsonResponse([{ id: 'prj_1' }])
        : jsonResponse({ traces: [traceRow], pagination: { limit: 5, nextCursor: null } });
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

  it('maps Finding filters onto the diagnostics query names', async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse({
        findings: [findingRow()],
        pagination: { limit: 10, nextCursor: 'finding-cursor' },
      }),
    );
    const client = createProvonClient(config, fetchImpl);

    const page = await client.listFindings({
      query: 'order',
      limit: 10,
      cursor: 'previous',
      severities: ['high', 'critical'],
      trackers: ['github'],
      reviewStatus: 'unreviewed',
      resolutionStatus: 'unresolved',
      queue: 'active',
      stages: ['verification', 'runtime'],
      minScore: 0.5,
      minConfidence: 0.6,
      lastSeenAfter: 100,
      lastSeenBefore: 200,
    });

    expect(page).toEqual({ findings: [findingRow()], nextCursor: 'finding-cursor' });
    const { url } = calls[0]!;
    expect(url.origin + url.pathname).toBe(
      'https://provon.test/v1/projects/prj_1/diagnostics/findings',
    );
    expect(url.searchParams.get('search')).toBe('order');
    expect(url.searchParams.get('severity')).toBe('high,critical');
    expect(url.searchParams.get('tracker')).toBe('github');
    expect(url.searchParams.get('reviewStatus')).toBe('unreviewed');
    expect(url.searchParams.get('resolutionStatus')).toBe('unresolved');
    expect(url.searchParams.get('queue')).toBe('active');
    expect(url.searchParams.get('stage')).toBe('verification,runtime');
    expect(url.searchParams.get('minDiagnosticScore')).toBe('0.5');
    expect(url.searchParams.get('minConfidence')).toBe('0.6');
    expect(url.searchParams.get('lastSeenAfter')).toBe('100');
    expect(url.searchParams.get('lastSeenBefore')).toBe('200');
    expect(url.searchParams.get('cursor')).toBe('previous');
    expect(url.searchParams.get('limit')).toBe('10');
  });

  it('reads the guardrail profile from the gateway settings route', async () => {
    const profile = { schema: 'provon.guardrails/v1', mode: 'audit', rules: [] };
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse(profile));
    const client = createProvonClient(config, fetchImpl);

    expect(await client.getGuardrails()).toEqual(profile);
    expect(new URL(calls[0]!.url).pathname).toBe('/v1/projects/prj_1/gateway/guardrails');
  });

  it('reads one trace with its span cursor and one span with its start hint', async () => {
    const { fetchImpl, calls } = fakeFetch((url) =>
      url.pathname.endsWith('/spans/spn_1')
        ? jsonResponse({ trace_id: 'trc_1', span_id: 'spn_1' })
        : jsonResponse({ summary: null, spanSummaries: [], hasMoreSpans: false }),
    );
    const client = createProvonClient(config, fetchImpl);

    await client.getTrace('trc_1', 25, 'span-cursor');
    await client.getSpan('trc_1', 'spn_1', 1234);

    expect(calls[0]!.url.searchParams.get('limit')).toBe('25');
    expect(calls[0]!.url.searchParams.get('cursor')).toBe('span-cursor');
    expect(calls[1]!.url.pathname).toBe('/v1/projects/prj_1/traces/trc_1/spans/spn_1');
    expect(calls[1]!.url.searchParams.get('startedAt')).toBe('1234');
  });

  it('reads trace stats, conversations, and a conversation span forest', async () => {
    const { fetchImpl, calls } = fakeFetch((url) => {
      if (url.pathname.endsWith('/traces/stats')) {
        return jsonResponse({
          start_ms: 1,
          end_ms: 2,
          bucket_ms: 3,
          buckets: [],
          issue_counts: { all: 0, errors: 0, guardrails: 0 },
        });
      }
      if (url.pathname.endsWith('/spans') && url.pathname.includes('/conversations/')) {
        return jsonResponse({
          conversationId: 'cnv_1',
          traceGroups: [],
          spanSummaries: [],
          totalSpanCount: 0,
          expectedSpanCount: 0,
          spansTruncated: false,
          hasMoreTraces: false,
          nextCursor: null,
        });
      }
      return jsonResponse({
        conversations: [],
        pagination: { limit: 5, nextCursor: 'conversation-cursor' },
      });
    });
    const client = createProvonClient(config, fetchImpl);

    await client.getTraceStats({ range: '24h', issue: 'errors', models: ['gpt-5'] });
    await client.listConversations({
      limit: 5,
      range: '7d',
      query: 'refund',
      userId: 'usr_1',
      filters: [{ type: 'number', column: 'duration_ms', operator: '>', value: 1000 }],
    });
    await client.getConversation('cnv_1', 30, 'older-turns');

    expect(calls[0]!.url.pathname).toBe('/v1/projects/prj_1/traces/stats');
    expect(calls[0]!.url.searchParams.get('range')).toBe('24h');
    expect(calls[0]!.url.searchParams.get('issue')).toBe('errors');
    expect(calls[1]!.url.pathname).toBe('/v1/projects/prj_1/conversations');
    expect(calls[1]!.url.searchParams.get('search')).toBe('refund');
    expect(calls[1]!.url.searchParams.get('userId')).toBe('usr_1');
    expect(JSON.parse(calls[1]!.url.searchParams.get('filter') ?? '[]')).toEqual([
      { type: 'number', column: 'duration_ms', operator: '>', value: 1000 },
    ]);
    expect(calls[2]!.url.pathname).toBe('/v1/projects/prj_1/conversations/cnv_1/spans');
    expect(calls[2]!.url.searchParams.get('traceLimit')).toBe('30');
    expect(calls[2]!.url.searchParams.get('cursor')).toBe('older-turns');
  });

  it('reads a trajectory, posts content refs, and pages observed users', async () => {
    const trajectory = {
      turns: [],
      traceGroups: [],
      spanSummaries: [],
      totalSpanCount: 0,
      spansTruncated: false,
      pagination: { limit: 20, nextCursor: null, prevCursor: null },
    };
    const { fetchImpl, calls } = fakeFetch((url) => {
      if (url.pathname.endsWith('/trajectory')) return jsonResponse(trajectory);
      if (url.pathname.endsWith('/trajectory/content'))
        return jsonResponse({
          contents: { 'trc_1:spn_1': { input_messages: [], output_messages: [] } },
        });
      if (url.pathname.endsWith('/observed-users'))
        return jsonResponse({
          users: [],
          pagination: { limit: 5, nextCursor: 'user-cursor' },
        });
      return jsonResponse({ user_id: 'usr_1' });
    });
    const client = createProvonClient(config, fetchImpl);
    const refs = [
      {
        currentSpan: { traceId: 'trc_1', spanId: 'spn_1' },
        previousSpan: null,
      },
    ] as const;

    await client.getConversationTrajectory('cnv_1', {
      limit: 10,
      cursor: 'page-2',
      anchorSpanId: 'spn_1',
    });
    const contents = await client.getTrajectoryContent(refs);
    const page = await client.listObservedUsers({ limit: 5, range: '7d', query: 'usr' });
    const user = await client.getObservedUser('usr_1');

    expect(calls[0]!.url.pathname).toBe('/v1/projects/prj_1/conversations/cnv_1/trajectory');
    expect(calls[0]!.url.searchParams.get('limit')).toBe('10');
    expect(calls[0]!.url.searchParams.get('cursor')).toBe('page-2');
    expect(calls[0]!.url.searchParams.get('anchorSpanId')).toBe('spn_1');
    expect(calls[1]!.url.pathname).toBe('/v1/projects/prj_1/trajectory/content');
    expect(calls[1]!.init?.method).toBe('POST');
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ refs });
    expect(contents).toEqual({
      'trc_1:spn_1': { input_messages: [], output_messages: [] },
    });
    expect(calls[2]!.url.pathname).toBe('/v1/projects/prj_1/observed-users');
    expect(calls[2]!.url.searchParams.get('search')).toBe('usr');
    expect(page.nextCursor).toBe('user-cursor');
    expect(calls[3]!.url.pathname).toBe('/v1/projects/prj_1/observed-users/usr_1');
    expect(user).toMatchObject({ user_id: 'usr_1' });
  });

  it('reads stats and project info, and batches span reads', async () => {
    const { fetchImpl, calls } = fakeFetch((url) => {
      if (url.pathname.endsWith('/diagnostics/findings/stats'))
        return jsonResponse({ startMs: 0, endMs: 1, bucketMs: 1, buckets: [] });
      if (url.pathname.endsWith('/traces/guardrail-stats'))
        return jsonResponse({ range: { startMs: 0, endMs: 1 }, rules: [] });
      if (url.pathname === '/v1/projects')
        return jsonResponse([{ id: 'prj_1', slug: 'demo', name: 'Demo', role: 'OWNER' }]);
      if (url.pathname.endsWith('/spans/spn_1')) return jsonResponse({ span_id: 'spn_1' });
      return jsonResponse({ error: 'not found' }, 404);
    });
    const client = createProvonClient(config, fetchImpl);

    await client.getFindingStats({ severities: ['high'], range: '7d' });
    await client.getGuardrailStats({ range: '24h', pluginIds: ['a', 'b'] });
    const project = await client.getProject();
    const spans = await client.getSpans([
      { traceId: 'trc_1', spanId: 'spn_1', startedAt: 10 },
      { traceId: 'trc_1', spanId: 'spn_missing' },
    ]);

    expect(calls[0]!.url.pathname).toBe('/v1/projects/prj_1/diagnostics/findings/stats');
    expect(calls[0]!.url.searchParams.get('severity')).toBe('high');
    expect(calls[0]!.url.searchParams.get('range')).toBe('7d');
    expect(calls[1]!.url.pathname).toBe('/v1/projects/prj_1/traces/guardrail-stats');
    expect(calls[1]!.url.searchParams.get('pluginId')).toBe('a,b');
    expect(calls[1]!.url.searchParams.get('range')).toBe('24h');
    expect(calls[2]!.url.pathname).toBe('/v1/projects');
    expect(project).toMatchObject({ id: 'prj_1', name: 'Demo' });
    expect(calls[3]!.url.searchParams.get('startedAt')).toBe('10');
    expect(spans).toEqual([
      { traceId: 'trc_1', spanId: 'spn_1', span: { span_id: 'spn_1' } },
      { traceId: 'trc_1', spanId: 'spn_missing', span: null },
    ]);
  });

  it('writes Finding state, handoffs, diagnosis runs, and rule backfills', async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse(findingRow()));
    const client = createProvonClient(config, fetchImpl);

    await client.updateFinding('fnd_1', {
      reviewStatus: 'dismissed',
      dismissalReason: 'duplicate',
    });
    await client.updateFinding('fnd_1', { resolutionStatus: 'resolved' });
    await client.createFindingHandoff('fnd_1', {
      provider: 'github',
      destination: { owner: 'acme', repo: 'app' },
    });
    await client.syncFindingWorkItem('fnd_1', 'wi_1');
    await client.runConversationDiagnosis({
      conversationId: 'cnv_1',
      lastActivityAt: 100,
      traceIds: ['trc_1'],
    });
    await client.requestRuleBackfill(
      'rule_1',
      { startMs: 100, endMs: 200, maxConversations: 10 },
      'key-1',
    );

    expect(calls[0]!.url.pathname).toBe('/v1/projects/prj_1/diagnostics/findings/fnd_1');
    expect(calls[0]!.init?.method).toBe('PATCH');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      reviewStatus: 'dismissed',
      dismissalReason: 'duplicate',
    });
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({
      resolutionStatus: 'resolved',
    });
    expect(calls[2]!.url.pathname).toBe('/v1/projects/prj_1/diagnostics/findings/fnd_1/handoffs');
    expect(calls[2]!.init?.method).toBe('POST');
    expect(JSON.parse(String(calls[2]!.init?.body))).toEqual({
      provider: 'github',
      destination: { owner: 'acme', repo: 'app' },
    });
    expect(calls[3]!.url.pathname).toBe(
      '/v1/projects/prj_1/diagnostics/findings/fnd_1/work-items/wi_1/sync',
    );
    expect(calls[4]!.url.pathname).toBe('/v1/projects/prj_1/diagnostics/analysis-runs');
    expect(JSON.parse(String(calls[4]!.init?.body))).toEqual({
      conversationId: 'cnv_1',
      lastActivityAt: 100,
      traceIds: ['trc_1'],
    });
    expect(calls[5]!.url.pathname).toBe(
      '/v1/projects/prj_1/diagnostics/rules/rule_1/backfill-requests',
    );
    expect(new Headers(calls[5]!.init?.headers).get('idempotency-key')).toBe('key-1');
    expect(JSON.parse(String(calls[5]!.init?.body))).toEqual({
      startMs: 100,
      endMs: 200,
      maxConversations: 10,
    });
  });

  it('reads Finding counts and the diagnostic rule catalog', async () => {
    const { fetchImpl, calls } = fakeFetch((url) =>
      url.pathname.endsWith('/counts')
        ? jsonResponse({
            byQueue: { all: 1, active: 1, resolved: 0, ignored: 0 },
            bySeverity: { high: 1 },
            byStage: {},
            byTracker: {},
          })
        : jsonResponse({
            rules: [
              {
                id: 'rule_1',
                key: 'runtime-reliability',
                name: 'Runtime reliability',
                description: 'Detect interruptions.',
                status: 'enabled',
                categoryKeys: ['runtime-interruption'],
                configuration: { keywords: [] },
              },
            ],
          }),
    );
    const client = createProvonClient(config, fetchImpl);

    const counts = await client.getFindingCounts({ severities: ['high'], queue: 'active' });
    const rules = await client.listDiagnosticRules();

    expect(counts.byQueue.active).toBe(1);
    expect(rules.map((rule) => rule.key)).toEqual(['runtime-reliability']);
    expect(calls[0]!.url.pathname).toBe('/v1/projects/prj_1/diagnostics/findings/counts');
    expect(calls[0]!.url.searchParams.get('severity')).toBe('high');
    expect(calls[0]!.url.searchParams.get('queue')).toBe('active');
    expect(calls[1]!.url.pathname).toBe('/v1/projects/prj_1/diagnostics/rules');
  });

  it('returns null when a trace, span, or Finding is missing', async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ error: 'not found' }, 404));
    const client = createProvonClient(config, fetchImpl);
    expect(await client.getTrace('trc_missing', 100)).toBeNull();
    expect(await client.getSpan('trc_missing', 'spn_missing')).toBeNull();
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

function fakeFetch(handler: (url: URL) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: Array<{ url: URL; init?: RequestInit }>;
} {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, ...(init ? { init } : {}) });
    return handler(url);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
