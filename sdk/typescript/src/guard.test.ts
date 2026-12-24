import { describe, expect, it } from 'vitest';
import { computeActionHash } from './action-hash.js';
import { assistantMessage, Provon, ProvonError, userMessage } from './index.js';
import type { GuardRequest, JsonObject, JsonValue, ProvonOptions } from './index.js';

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

function evaluationFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    evaluationId: 'ev_1',
    status: 'completed',
    cursor: 'cur_1',
    decision: 'allow',
    mode: 'enforce',
    callId: 'call_1',
    actionHash: '',
    matched: false,
    wouldBlock: false,
    wouldAsk: false,
    decisionSource: 'none',
    assessment: null,
    rule: null,
    reason: null,
    failure: null,
    durationMs: 12,
    ...overrides,
  };
}

function requestBodyHash(body: unknown): Promise<string> {
  const toolCall = (body as { toolCall: { kind: string; name: string; arguments: JsonValue } })
    .toolCall;
  return computeActionHash({
    kind: toolCall.kind,
    name: toolCall.name,
    arguments: toolCall.arguments,
  });
}

async function signedResponse(
  request: CapturedRequest,
  overrides: Record<string, unknown> = {},
): Promise<Response> {
  const actionHash = await requestBodyHash(request.body);
  return jsonResponse(evaluationFixture({ actionHash, ...overrides }));
}

const TOOL = { kind: 'shell' as const, name: 'Bash', arguments: { command: 'npm test' } };

describe('guard.decide', () => {
  it('规范化请求并返回 allow 的最终决定', async () => {
    const { provon, requests } = createClient(async (request) => signedResponse(request));
    const request: GuardRequest = {
      conversationId: 'conv_1',
      toolCall: { ...TOOL, name: '  Bash  ' },
      delta: [userMessage('Run tests', { id: 'm1' }), assistantMessage('Sure', { id: 'm2' })],
      source: 'claude',
      workspace: { cwd: '/repo' },
    };

    const verdict = await provon.guard.decide(request);

    expect(verdict).toMatchObject({
      decision: 'allow',
      allowed: true,
      failed: false,
      reason: null,
      error: null,
    });
    expect(verdict.evaluation?.allowed).toBe(true);
    expect(requests).toHaveLength(1);
    const sent = requests[0]!;
    expect(sent.url).toBe('https://api.provon.dev/v1/guard');
    expect(sent.method).toBe('POST');
    expect(sent.headers.get('authorization')).toBe('Bearer pvk_test');
    expect(sent.headers.get('x-provon-record-decision')).toBe('1');
    expect(sent.headers.get('x-otel-trace-id')).toBeNull();
    expect(sent.body).toEqual({
      conversationId: 'conv_1',
      toolCall: { kind: 'shell', name: 'Bash', arguments: { command: 'npm test' } },
      delta: [
        { kind: 'user', source: 'root_user', text: 'Run tests', id: 'm1' },
        { kind: 'assistant', text: 'Sure', id: 'm2' },
      ],
      source: 'claude',
      workspace: { cwd: '/repo' },
    });
  });

  it('按 projectId、trace 与 recordDecision 生成路由和请求头', async () => {
    const { provon, requests } = createClient(async (request) => signedResponse(request));
    await provon.guard.decide(
      { conversationId: 'conv_1', toolCall: TOOL },
      {
        projectId: 'proj 1',
        traceId: 'a'.repeat(32),
        parentSpanId: 'b'.repeat(16),
        recordDecision: false,
        headers: { 'x-call': '1' },
      },
    );
    const sent = requests[0]!;
    expect(sent.url).toBe('https://api.provon.dev/v1/projects/proj%201/guard');
    expect(sent.headers.get('x-otel-trace-id')).toBe('a'.repeat(32));
    expect(sent.headers.get('x-otel-parent-span-id')).toBe('b'.repeat(16));
    expect(sent.headers.get('x-call')).toBe('1');
    expect(sent.headers.get('x-provon-record-decision')).toBeNull();
  });

  it('静态 header 显式设置 record-decision 时不再自动注入', async () => {
    const { provon, requests } = createClient(async (request) => signedResponse(request), {
      headers: { 'X-Provon-Record-Decision': '0' },
    });
    await provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL });
    expect(requests[0]!.headers.get('x-provon-record-decision')).toBe('0');
  });

  it('按 kind 拍平 mcp/network/file_write 条件字段并拒绝错放', async () => {
    const { provon, requests } = createClient(async (request) => signedResponse(request));
    await provon.guard.decide({
      conversationId: 'conv_1',
      toolCall: {
        kind: 'mcp',
        name: 'search',
        mcp: { server: 'github', tool: 'search', connector: 'github' },
        arguments: { query: 'repo:provon' },
      },
    });
    expect(requests[0]!.body).toMatchObject({
      toolCall: {
        kind: 'mcp',
        name: 'search',
        mcp: { server: 'github', tool: 'search', connector: 'github' },
      },
    });

    await provon.guard.decide({
      conversationId: 'conv_1',
      toolCall: {
        kind: 'network',
        name: 'fetch',
        network: { host: 'example.com', protocol: 'https', port: 443 },
      },
    });
    expect(requests[1]!.body).toMatchObject({
      toolCall: { kind: 'network', network: { host: 'example.com', port: 443 } },
    });

    await provon.guard.decide({
      conversationId: 'conv_1',
      toolCall: { kind: 'file_write', name: 'Write', files: ['/repo/a.ts'], arguments: {} },
    });
    expect(requests[2]!.body).toMatchObject({
      toolCall: { kind: 'file_write', files: ['/repo/a.ts'], arguments: {} },
    });

    await expect(
      provon.guard.decide({
        conversationId: 'conv_1',
        toolCall: { kind: 'mcp', name: 'search' } as never,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      provon.guard.decide({
        conversationId: 'conv_1',
        toolCall: {
          kind: 'shell',
          name: 'Bash',
          mcp: { server: 'github' },
        } as never,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('Date 等非 JSON 参数在发请求前抛 invalid_request，且不受 onFailure 影响', async () => {
    const { provon, requests } = createClient(async (request) => signedResponse(request));
    await expect(
      provon.guard.decide(
        {
          conversationId: 'conv_1',
          toolCall: {
            kind: 'shell',
            name: 'Bash',
            arguments: { at: new Date() } as unknown as JsonValue,
          },
        },
        { onFailure: 'open' },
      ),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(requests).toHaveLength(0);
  });

  it('拒绝类型错误的顶层可选字段，并把 null 视为缺省', async () => {
    const { provon, requests } = createClient(async (request) => signedResponse(request));
    for (const bad of [
      { cursor: 1 },
      { source: {} },
      { retainedUserInstructions: 'run' },
      { retainedUserInstructions: [1] },
      { isCompacted: 'yes' },
      { runtime: [] },
      { agent: 'main' },
      { workspace: 'cwd' },
      { projectInstructions: ['not-an-object'] },
      { delta: ['not-an-object'] },
    ]) {
      await expect(
        provon.guard.decide(
          { conversationId: 'conv_1', toolCall: TOOL, ...(bad as object) } as GuardRequest,
          { onFailure: 'open' },
        ),
      ).rejects.toMatchObject({ code: 'invalid_request' });
    }
    expect(requests).toHaveLength(0);

    const accepted = await provon.guard.decide({
      conversationId: 'conv_1',
      toolCall: { ...TOOL, mcp: null, callId: null } as never,
      delta: null,
      cursor: null,
      source: null,
      isCompacted: null,
      runtime: null,
      agent: null,
      workspace: null,
      projectInstructions: null,
    } as never);
    expect(accepted.decision).toBe('allow');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body).toEqual({
      conversationId: 'conv_1',
      toolCall: { kind: 'shell', name: 'Bash', arguments: { command: 'npm test' } },
    });
  });

  it('INVALID_GUARD_REQUEST 作为调用方错误不受 failureHandling 影响', async () => {
    const { provon } = createClient(
      () =>
        jsonResponse(
          {
            error: {
              code: 'INVALID_GUARD_REQUEST',
              message: 'delta entries must be objects',
              details: { field: 'delta' },
            },
          },
          400,
        ),
      { failureHandling: 'open' },
    );
    await expect(
      provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL }),
    ).rejects.toMatchObject({ code: 'INVALID_GUARD_REQUEST', field: 'delta' });
  });

  it('错误体嵌套对象缺少 message 时回退顶层字段', async () => {
    const { provon } = createClient(() =>
      jsonResponse({ error: { code: 'BROKEN' }, message: 'top-level', field: 'cursor' }, 500),
    );
    await expect(
      provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL }, { onFailure: 'throw' }),
    ).rejects.toMatchObject({ code: 'BROKEN', message: 'top-level', field: 'cursor' });
  });

  it('按 failureHandling 处理传输与 API 失败', async () => {
    const apiFailure = () =>
      jsonResponse({ error: { code: 'SETTINGS_UNAVAILABLE', message: 'settings down' } }, 503);

    const throwing = createClient(apiFailure);
    await expect(
      throwing.provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL }),
    ).rejects.toMatchObject({ code: 'SETTINGS_UNAVAILABLE', status: 503 });

    const open = createClient(apiFailure, { failureHandling: 'open' });
    await expect(
      open.provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL }),
    ).resolves.toEqual({
      decision: 'allow',
      allowed: true,
      failed: true,
      reason: null,
      evaluation: null,
      error: { code: 'SETTINGS_UNAVAILABLE', status: 503, message: 'settings down' },
    });

    const closed = createClient(apiFailure, { failureHandling: 'closed' });
    await expect(
      closed.provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL }),
    ).resolves.toEqual({
      decision: 'deny',
      allowed: false,
      failed: true,
      reason: 'settings down',
      evaluation: null,
      error: { code: 'SETTINGS_UNAVAILABLE', status: 503, message: 'settings down' },
    });
  });

  it('401/403/413 在 open 与 closed 下都拒绝', async () => {
    for (const status of [401, 403, 413]) {
      const { provon } = createClient(() => jsonResponse({ message: 'blocked' }, status), {
        failureHandling: 'open',
      });
      const verdict = await provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL });
      expect(verdict.decision).toBe('deny');
      expect(verdict.allowed).toBe(false);
      expect(verdict.failed).toBe(true);
      expect(verdict.error).toMatchObject({ status, message: 'blocked' });
    }
  });

  it('网络失败与超时按策略映射', async () => {
    const network = createClient(() => Promise.reject(new TypeError('fetch failed')), {
      failureHandling: 'open',
    });
    const networkVerdict = await network.provon.guard.decide({
      conversationId: 'conv_1',
      toolCall: TOOL,
    });
    expect(networkVerdict.decision).toBe('allow');
    expect(networkVerdict.failed).toBe(true);
    expect(networkVerdict.error?.code).toBe('network_error');

    const hanging = createClient(() => new Promise<Response>(() => {}));
    await expect(
      hanging.provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL }, { timeoutMs: 5 }),
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  it('not_evaluated、failed、ask 与 onAsk 的分类', async () => {
    const notEvaluated = createClient(async (request) =>
      signedResponse(request, { status: 'not_evaluated', decision: 'allow' }),
    );
    const closed = await notEvaluated.provon.guard.decide(
      { conversationId: 'conv_1', toolCall: TOOL },
      { onFailure: 'closed' },
    );
    expect(closed).toMatchObject({
      decision: 'deny',
      failed: true,
      reason: 'Guardrail evaluation did not run.',
    });
    expect(closed.evaluation?.status).toBe('not_evaluated');
    const open = await notEvaluated.provon.guard.decide(
      { conversationId: 'conv_1', toolCall: TOOL },
      { onFailure: 'open' },
    );
    expect(open).toMatchObject({ decision: 'allow', allowed: true, failed: true });

    const failedReview = createClient(async (request) =>
      signedResponse(request, {
        status: 'failed',
        decision: 'deny',
        reason: null,
        failure: { kind: 'timeout', retryable: true, message: 'review timed out' },
      }),
    );
    const failed = await failedReview.provon.guard.decide({
      conversationId: 'conv_1',
      toolCall: TOOL,
    });
    expect(failed).toMatchObject({
      decision: 'deny',
      failed: true,
      reason: 'review timed out',
    });

    const asks = createClient(async (request) =>
      signedResponse(request, { decision: 'ask', reason: null }),
    );
    const defaultAsk = await asks.provon.guard.decide({
      conversationId: 'conv_1',
      toolCall: TOOL,
    });
    expect(defaultAsk).toMatchObject({
      decision: 'deny',
      allowed: false,
      failed: false,
      reason: 'Confirmation required before running this tool call.',
    });
    const surfaced = await asks.provon.guard.decide(
      { conversationId: 'conv_1', toolCall: TOOL },
      { onAsk: 'return' },
    );
    expect(surfaced).toMatchObject({ decision: 'ask', allowed: false, failed: false });
  });

  it('actionHash 不匹配始终拒绝且不暴露未验证评估', async () => {
    const { provon } = createClient(() =>
      jsonResponse(evaluationFixture({ actionHash: 'sha256:deadbeef' })),
    );
    const verdict = await provon.guard.decide(
      { conversationId: 'conv_1', toolCall: TOOL },
      { onFailure: 'throw' },
    );
    expect(verdict).toEqual({
      decision: 'deny',
      allowed: false,
      failed: true,
      reason: 'Provon guard returned a decision for a different action.',
      evaluation: null,
      error: {
        code: 'action_hash_mismatch',
        message: 'Provon guard returned a decision for a different action.',
      },
    });
  });

  it('畸形 200 响应返回 invalid_response 并按策略处理', async () => {
    const malformed = () => jsonResponse({ evaluationId: 'ev_1', decision: 'allow' });
    const throwing = createClient(malformed);
    await expect(
      throwing.provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
    const open = createClient(malformed, { failureHandling: 'open' });
    const verdict = await open.provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL });
    expect(verdict.decision).toBe('allow');
    expect(verdict.failed).toBe(true);
    expect(verdict.error?.code).toBe('invalid_response');
  });

  it('游标被拒时去掉 cursor 重试一次', async () => {
    let count = 0;
    const { provon, requests } = createClient(async (request) => {
      count += 1;
      if (count === 1) {
        return jsonResponse(
          {
            error: {
              code: 'INVALID_GUARD_REQUEST',
              message: 'cursor does not match conversationId',
              details: { field: 'cursor' },
            },
          },
          400,
        );
      }
      return signedResponse(request, { cursor: 'cur_new' });
    });
    const verdict = await provon.guard.decide({
      conversationId: 'conv_1',
      cursor: 'stale',
      toolCall: TOOL,
    });
    expect(verdict.decision).toBe('allow');
    expect(requests).toHaveLength(2);
    expect((requests[0]!.body as JsonObject).cursor).toBe('stale');
    expect((requests[1]!.body as JsonObject).cursor).toBeUndefined();
  });

  it('decideEnvelope 校验并核对 envelope 的 actionHash', async () => {
    const { provon, requests } = createClient(async (request) => signedResponse(request));
    const envelope: JsonObject = {
      conversationId: 'conv_raw',
      toolCall: { kind: 'shell', name: 'Bash', arguments: { command: 'npm test' } },
      delta: [{ kind: 'user', source: 'root_user', text: 'run' }],
    };
    const verdict = await provon.guard.decideEnvelope(envelope);
    expect(verdict.decision).toBe('allow');
    expect(requests[0]!.body).toEqual(envelope);

    await expect(provon.guard.decideEnvelope({ conversationId: 'conv_raw' })).rejects.toMatchObject(
      { code: 'invalid_request' },
    );
  });

  it('校验选项与客户端配置', async () => {
    const { provon } = createClient(async (request) => signedResponse(request));
    await expect(
      provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL }, {
        onAsk: 'maybe',
      } as never),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      provon.guard.decide({ conversationId: 'conv_1', toolCall: TOOL }, { timeoutMs: 0 }),
    ).rejects.toMatchObject({ code: 'invalid_request' });

    expect(() => new Provon({ apiKey: '' })).toThrow(ProvonError);
    for (const bad of [
      { apiKey: 'pvk', timeoutMs: 0 },
      { apiKey: 'pvk', baseUrl: '/' },
      { apiKey: 'pvk', baseUrl: '//' },
      { apiKey: 'pvk', failureHandling: 'sometimes' as never },
    ]) {
      let caught: unknown;
      try {
        new Provon(bad);
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ code: 'invalid_configuration' });
    }
  });
});
