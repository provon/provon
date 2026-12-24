import { describe, expect, it } from 'vitest';
import { Provon } from './index.js';
import type { ProvonOptions } from './index.js';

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
    const text = typeof requestInit.body === 'string' ? requestInit.body : '';
    const captured: CapturedRequest = {
      url,
      method: requestInit.method ?? 'GET',
      headers: new Headers(requestInit.headers),
      body: text.length > 0 ? (JSON.parse(text) as unknown) : undefined,
    };
    requests.push(captured);
    return handler(captured);
  }) as typeof fetch;
  return {
    provon: new Provon({ apiKey: 'pvk_test', fetch: fetchImpl, ...options }),
    requests,
  };
}

function memoryRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'mmem_1',
    projectId: 'proj_1',
    ruleId: 'rule_1',
    kind: 'workflow',
    status: 'active',
    content: 'Run the release steps in order.',
    title: 'Release',
    topics: ['release'],
    confidence: 0.9,
    fingerprint: 'fp_1',
    citations: [{ conversationId: 'conv_1' }],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_001,
    revision: 3,
    ...overrides,
  };
}

describe('memories', () => {
  it('context 发送默认参数、解析记录并支持 projectId 限定路由', async () => {
    const { provon, requests } = createClient(() =>
      jsonResponse({ context: 'framed context', memories: [memoryRecord()] }),
    );
    const context = await provon.memories.context({ query: '  deploy steps  ' });
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe('/v1/memories/context');
    expect(url.searchParams.get('layer')).toBe('recall');
    expect(url.searchParams.get('q')).toBe('deploy steps');
    expect(url.searchParams.get('limit')).toBe('8');
    expect(context.context).toBe('framed context');
    expect(context.memories).toHaveLength(1);
    expect(context.memories[0]).toMatchObject({ id: 'mmem_1', kind: 'workflow', title: 'Release' });

    await provon.memories.context({ layer: 'baseline' }, { projectId: 'proj 1' });
    const baselineUrl = new URL(requests[1]!.url);
    expect(baselineUrl.pathname).toBe('/v1/projects/proj%201/memories/context');
    expect(baselineUrl.searchParams.get('layer')).toBe('baseline');
    expect(baselineUrl.searchParams.get('limit')).toBeNull();
  });

  it('context 对空结果返回 null context，并对 API 错误抛出异常', async () => {
    const empty = createClient(() => jsonResponse({ context: null, memories: [] }));
    await expect(empty.provon.memories.context()).resolves.toEqual({
      context: null,
      memories: [],
    });

    const failing = createClient(() =>
      jsonResponse({ error: { code: 'FORBIDDEN', message: 'missing memory:read' } }, 403),
    );
    await expect(failing.provon.memories.context()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
      message: 'missing memory:read',
    });

    const invalid = createClient(() => jsonResponse({ context: null, memories: [] }));
    await expect(
      invalid.provon.memories.context({ layer: 'recent' as never }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(invalid.requests).toHaveLength(0);
  });

  it('list 与 search 映射查询参数并解析列表', async () => {
    const { provon, requests } = createClient(() =>
      jsonResponse({ memories: [memoryRecord({ title: undefined })] }),
    );
    const list = await provon.memories.list({
      kind: 'workflow',
      status: 'active',
      query: '  release  ',
      limit: 5,
      offset: 10,
    });
    const listUrl = new URL(requests[0]!.url);
    expect(listUrl.pathname).toBe('/v1/memories');
    expect(listUrl.searchParams.get('kind')).toBe('workflow');
    expect(listUrl.searchParams.get('status')).toBe('active');
    expect(listUrl.searchParams.get('q')).toBe('release');
    expect(listUrl.searchParams.get('limit')).toBe('5');
    expect(listUrl.searchParams.get('offset')).toBe('10');
    expect(list.memories[0]?.title).toBeUndefined();

    await provon.memories.search({ kind: 'workflow', query: 'deploy' }, { projectId: 'proj_1' });
    const searchUrl = new URL(requests[1]!.url);
    expect(searchUrl.pathname).toBe('/v1/projects/proj_1/memories/search');
    expect(searchUrl.searchParams.get('kind')).toBe('workflow');
    expect(searchUrl.searchParams.get('q')).toBe('deploy');

    await expect(provon.memories.list({ status: 'gone' as never })).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('sync、get、update、delete 对应各自 HTTP 方法与路径', async () => {
    const recorder: CapturedRequest[] = [];
    const { provon, requests } = createClient((request) => {
      recorder.push(request);
      if (request.url.includes('/sync')) {
        return jsonResponse({
          created: 1,
          updated: 0,
          upserted: 1,
          synced: [{ id: 'mmem_1', fingerprint: 'fp_1' }],
          tombstonedFingerprints: [],
          conflictedFingerprints: [],
        });
      }
      if (request.method === 'DELETE') return jsonResponse({ deleted: true });
      return jsonResponse({ memory: memoryRecord() });
    });

    const synced = await provon.memories.sync({
      entries: [{ kind: 'workflow', content: 'Run the release steps in order.' }],
    });
    expect(synced).toMatchObject({ created: 1, updated: 0, upserted: 1 });
    expect(synced.synced).toEqual([{ id: 'mmem_1', fingerprint: 'fp_1' }]);
    expect(requests[0]!.method).toBe('POST');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/memories/sync');
    expect(requests[0]!.body).toEqual({
      entries: [{ kind: 'workflow', content: 'Run the release steps in order.' }],
    });

    const fetched = await provon.memories.get('mmem_1', { projectId: 'proj_1' });
    expect(fetched.id).toBe('mmem_1');
    expect(requests[1]!.method).toBe('GET');
    expect(new URL(requests[1]!.url).pathname).toBe('/v1/projects/proj_1/memories/mmem_1');

    const updated = await provon.memories.update('mmem_1', {
      content: 'Use pnpm release after CI is green.',
      title: null,
      status: 'invalid',
    });
    expect(updated.id).toBe('mmem_1');
    expect(requests[2]!.method).toBe('PATCH');
    expect(new URL(requests[2]!.url).pathname).toBe('/v1/memories/mmem_1');
    expect(requests[2]!.body).toEqual({
      content: 'Use pnpm release after CI is green.',
      title: null,
      status: 'invalid',
    });

    const deleted = await provon.memories.delete('mmem_1');
    expect(deleted).toEqual({ deleted: true });
    expect(requests[3]!.method).toBe('DELETE');
    expect(new URL(requests[3]!.url).pathname).toBe('/v1/memories/mmem_1');

    await expect(provon.memories.sync({ entries: 'bad' as never })).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('严格校验响应形状', async () => {
    const missingList = createClient(() => jsonResponse({ context: 'x' }));
    await expect(missingList.provon.memories.context()).rejects.toMatchObject({
      code: 'invalid_response',
    });
    const badRecord = createClient(() =>
      jsonResponse({ memories: [memoryRecord({ confidence: 'high' })] }),
    );
    await expect(badRecord.provon.memories.list()).rejects.toMatchObject({
      code: 'invalid_response',
    });
    const badGet = createClient(() => jsonResponse({ memory: { id: 'mmem_1' } }));
    await expect(badGet.provon.memories.get('mmem_1')).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });
});
