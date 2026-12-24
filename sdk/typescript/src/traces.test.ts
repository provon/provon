import { describe, expect, it } from 'vitest';
import { Provon } from './index.js';
import type { OtlpTraceExport, ProvonOptions } from './index.js';

interface CapturedRequest {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

type Handler = (request: CapturedRequest) => Response | Promise<Response>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createClient(
  handler: Handler,
  options: Partial<ProvonOptions> = {},
): { provon: Provon; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const requestInit = init ?? {};
    let body: unknown;
    if (typeof requestInit.body === 'string') {
      body = requestInit.body.length > 0 ? (JSON.parse(requestInit.body) as unknown) : undefined;
    } else {
      body = requestInit.body;
    }
    const captured: CapturedRequest = {
      url,
      method: requestInit.method ?? 'GET',
      headers: new Headers(requestInit.headers),
      body,
    };
    requests.push(captured);
    return handler(captured);
  }) as typeof fetch;
  return {
    provon: new Provon({ apiKey: 'pvk_test', fetch: fetchImpl, ...options }),
    requests,
  };
}

function traceSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    trace_id: 'trace_1',
    root_span_id: 'span_root',
    root_span_name: 'root',
    root_span_started_at: 1,
    started_at: 1,
    finished_at: 2,
    duration_ms: 1,
    span_count: 2,
    error_span_count: 0,
    status: 'ok',
    user_id: null,
    user_hash: null,
    conversation_id: 'conv_1',
    environments: ['prod'],
    types: ['agent'],
    models: ['gpt'],
    providers: ['openai'],
    agents: ['claude'],
    workflows: ['build'],
    guardrail_hits: { pii: 1 },
    input_tokens: 10,
    output_tokens: 20,
    reasoning_output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    total_tokens: 30,
    total_cost_usd: 0.01,
    first_ingested_at: 1,
    last_ingested_at: 2,
    updated_at: 3,
    input_preview: 'hi',
    output_preview: 'hello',
    ...overrides,
  };
}

function overviewSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    traceId: 'trace_1',
    rootSpanId: 'span_root',
    rootSpanName: 'root',
    startMs: 1,
    endMs: 2,
    durationMs: 1,
    spanCount: 2,
    errorSpanCount: 0,
    totalCostUsd: null,
    environment: 'prod',
    modelId: 'gpt',
    providerName: 'openai',
    spanType: 'invoke_agent',
    userId: null,
    conversationId: 'conv_1',
    inputPreview: 'hi',
    outputPreview: 'hello',
    ...overrides,
  };
}

function spanSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    traceId: 'trace_1',
    spanId: 'span_root',
    parentSpanId: null,
    name: 'root',
    kind: 'INTERNAL',
    startMs: 1,
    endMs: 2,
    status: 'OK',
    inputCostUsd: null,
    outputCostUsd: null,
    reasoningOutputCostUsd: null,
    cacheCreationInputCostUsd: null,
    cacheReadInputCostUsd: null,
    totalCostUsd: null,
    inputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    cacheCreationInputTokens: null,
    cacheReadInputTokens: null,
    environment: null,
    modelId: null,
    providerName: null,
    spanType: null,
    userId: null,
    conversationId: null,
    ...overrides,
  };
}

function traceSpan(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    user_id: null,
    conversation_id: 'conv_1',
    trace_id: 'trace_1',
    span_id: 'span_root',
    parent_span_id: null,
    name: 'root',
    kind: 'INTERNAL',
    start_ms: 1,
    end_ms: 2,
    status: 'OK',
    attributes: { 'gen_ai.operation.name': 'invoke_agent' },
    resource_attributes: { 'service.name': 'agent' },
    scope_name: null,
    events: [{ name: 'ev', time_ms: 2, attributes: { ok: true } }],
    ...overrides,
  };
}

const OTLP: OtlpTraceExport = {
  resourceSpans: [
    {
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'agent' } }] },
      scopeSpans: [
        {
          scope: { name: 'test' },
          spans: [
            {
              traceId: 'a'.repeat(32),
              spanId: 'b'.repeat(16),
              name: 'tool',
              kind: 1,
              startTimeUnixNano: '1700000000000000000',
              endTimeUnixNano: '1700000001000000000',
              status: { code: 1 },
              attributes: [],
            },
          ],
        },
      ],
    },
  ],
};

const INGEST_RESULT = { partialSuccess: {}, queued: true, jobId: 'job_1' };

describe('traces', () => {
  it('ingest 上传 OTLP JSON 并解析响应', async () => {
    const { provon, requests } = createClient(() => jsonResponse(INGEST_RESULT));
    const result = await provon.traces.ingest(OTLP);
    expect(result).toEqual({ partialSuccess: {}, queued: true, jobId: 'job_1' });
    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url).toBe('https://api.provon.dev/v1/traces');
    expect(requests[0]!.headers.get('content-type')).toBe('application/json');
    expect(requests[0]!.headers.get('x-provon-record-decision')).toBeNull();
    expect(requests[0]!.body).toEqual(OTLP);

    const bad = createClient(() => jsonResponse({ queued: true }));
    await expect(bad.provon.traces.ingest(OTLP)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('ingestBytes 上传已编码字节并传递编码头', async () => {
    const { provon, requests } = createClient(() => jsonResponse(INGEST_RESULT));
    const bytes = new Uint8Array([1, 2, 3]);
    const result = await provon.traces.ingestBytes(bytes, {
      contentType: 'application/x-protobuf',
      contentEncoding: 'gzip',
      headers: { 'x-extra': '1' },
    });
    expect(result.jobId).toBe('job_1');
    const sent = requests[0]!;
    expect(sent.headers.get('content-type')).toBe('application/x-protobuf');
    expect(sent.headers.get('content-encoding')).toBe('gzip');
    expect(sent.headers.get('x-extra')).toBe('1');
    expect(sent.body).toEqual(bytes);

    await expect(
      provon.traces.ingestBytes(bytes, { contentType: 'text/plain' as never }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('list 映射查询参数并解析 trace 摘要', async () => {
    const { provon, requests } = createClient(() =>
      jsonResponse({
        traces: [traceSummary()],
        pagination: { limit: 20, nextCursor: 'next' },
      }),
    );
    const result = await provon.traces.list({
      query: 'checkout',
      searchType: ['span-name', 'content'],
      level: ['error', 'unknown'],
      issue: 'errors',
      limit: 20,
      cursor: 'cursor_1',
      filter: 'encoded',
      range: '6h',
    });
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe('/v1/traces');
    expect(url.searchParams.get('query')).toBe('checkout');
    expect(url.searchParams.get('searchType')).toBe('span-name,content');
    expect(url.searchParams.get('level')).toBe('error,unknown');
    expect(url.searchParams.get('issue')).toBe('errors');
    expect(url.searchParams.get('limit')).toBe('20');
    expect(url.searchParams.get('cursor')).toBe('cursor_1');
    expect(url.searchParams.get('filter')).toBe('encoded');
    expect(url.searchParams.get('range')).toBe('6h');
    expect(result.pagination).toEqual({ limit: 20, nextCursor: 'next' });
    expect(result.traces[0]).toMatchObject({
      trace_id: 'trace_1',
      guardrail_hits: { pii: 1 },
      input_preview: 'hi',
    });

    await provon.traces.list({}, { projectId: 'proj_1' });
    expect(new URL(requests[1]!.url).pathname).toBe('/v1/projects/proj_1/traces');

    await expect(provon.traces.list({ searchType: ['bogus'] as never })).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(provon.traces.list({ limit: 501 })).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(provon.traces.list({ issue: 'other' as never })).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('list 对缺失字段的响应抛 invalid_response', async () => {
    const { provon } = createClient(() => jsonResponse({ traces: [traceSummary()] }));
    await expect(provon.traces.list()).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('get 返回 trace overview', async () => {
    const { provon, requests } = createClient(() =>
      jsonResponse({
        summary: overviewSummary(),
        spanSummaries: [spanSummary()],
        spanLimit: 50,
        nextSpanCursor: null,
        hasMoreSpans: false,
        totalSpanCount: 1,
      }),
    );
    const overview = await provon.traces.get(
      'trace_1',
      { limit: 50, cursor: 'span_cursor' },
      { projectId: 'proj_1' },
    );
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe('/v1/projects/proj_1/traces/trace_1');
    expect(url.searchParams.get('limit')).toBe('50');
    expect(url.searchParams.get('cursor')).toBe('span_cursor');
    expect(overview.summary.traceId).toBe('trace_1');
    expect(overview.spanSummaries[0]).toMatchObject({ spanId: 'span_root', kind: 'INTERNAL' });
    expect(overview.totalSpanCount).toBe(1);
  });

  it('缺失 trace 返回 404，且 summary 不再是可空字段', async () => {
    const missing = createClient(() =>
      jsonResponse({ error: { code: 'TRACE_NOT_FOUND', message: 'Trace not found' } }, 404),
    );
    await expect(missing.provon.traces.get('trace_missing')).rejects.toMatchObject({
      code: 'TRACE_NOT_FOUND',
      status: 404,
      message: 'Trace not found',
    });

    const invalid = createClient(() => jsonResponse({ summary: null, spanSummaries: [] }));
    await expect(invalid.provon.traces.get('trace_1')).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('spans 解析规范化 span 与分页', async () => {
    const { provon, requests } = createClient(() =>
      jsonResponse({
        spans: [traceSpan()],
        pagination: { limit: 100, nextCursor: null },
      }),
    );
    const result = await provon.traces.spans('trace_1', { limit: 100 });
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/traces/trace_1/spans');
    expect(new URL(requests[0]!.url).searchParams.get('limit')).toBe('100');
    expect(result.spans[0]).toMatchObject({
      trace_id: 'trace_1',
      attributes: { 'gen_ai.operation.name': 'invoke_agent' },
      events: [{ name: 'ev', attributes: { ok: true } }],
    });
    expect(result.pagination).toEqual({ limit: 100, nextCursor: null });

    const malformed = createClient(() =>
      jsonResponse({
        spans: [{ trace_id: 'trace_1' }],
        pagination: { limit: 100, nextCursor: null },
      }),
    );
    await expect(malformed.provon.traces.spans('trace_1')).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });
});
