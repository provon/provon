import { describe, expect, it, vi } from 'vitest';
import {
  buildGuardrailEvaluationRequest,
  Provon,
  ProvonError,
  toTranscriptEntry,
} from './index.js';
import type { GuardrailEvaluationResponseBody } from './types.js';

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

const successBody: GuardrailEvaluationResponseBody = {
  evaluationId: 'rev_01J9Z8Y6R7Q3M2V5',
  status: 'completed',
  cursor: 'cur_01J9Z8',
  decision: 'ask',
  mode: 'enforce',
  callId: 'call_2',
  actionHash: 'sha256:9f2c4e',
  matched: true,
  wouldBlock: false,
  wouldAsk: true,
  decisionSource: 'model',
  assessment: {
    outcome: 'deny',
    riskLevel: 'medium',
    userAuthorization: 'low',
    pDeny: 62,
    rationale: 'The command removes a directory without confirming its contents.',
  },
  rule: {
    pluginId: 'provon.guard.action-authorization',
    policyId: 'default',
    action: 'block',
    direction: 'output',
    category: 'authorization',
  },
  reason: 'Action authorization requires confirmation.',
  failure: null,
  durationMs: 842,
};

function createFetchMock() {
  return vi.fn<typeof fetch>();
}

describe('Provon.evaluateToolCall', () => {
  it('posts the default envelope with auth and JSON headers', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({ apiKey: 'sk_test_123', fetch: fetchMock });

    await client.evaluateToolCall({ name: 'bash', conversationId: 'conv_default' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.provon.dev/v1/eval');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer sk_test_123',
      'Content-Type': 'application/json',
      Accept: 'application/json',
    });

    const envelope = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(envelope.stage).toBe('tool_call_pre');
    expect(envelope.conversationId).toBe('conv_default');
    expect(envelope.toolCall).toEqual({ kind: 'native_tool', name: 'bash' });
  });

  it('maps the friendly input onto the incremental snake_case envelope', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await client.evaluateToolCall({
      name: 'Bash',
      kind: 'shell',
      arguments: { command: 'rm -rf build' },
      callId: 'call_2',
      cwd: '/repo',
      justification: 'The user asked to clean build artifacts.',
      conversationId: 'conv_123',
      cursor: 'cur_prev',
      source: 'dsh',
      delta: [
        { id: 'msg_1', role: 'user', content: 'Clean up the build directory.' },
        { id: 'msg_2', role: 'assistant', content: 'I will inspect it first.' },
      ],
      retainedUserInstructions: ['Do not touch migrations.'],
      isCompacted: false,
      runtime: {
        sandboxMode: 'workspace-write',
        approvalPolicy: 'on-request',
        network: 'restricted',
      },
      agent: {
        origin: 'main',
        delegationDepth: 0,
        agentName: 'lead',
        agentId: 'agent_1',
        rootSessionId: 'session_123',
      },
      workspace: { cwd: '/repo', gitBranch: 'feat/clean', gitHead: 'abc1234' },
      projectInstructions: [{ path: '/repo/AGENTS.md', text: 'Confirm before deletion.' }],
    });

    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({
      stage: 'tool_call_pre',
      conversationId: 'conv_123',
      cursor: 'cur_prev',
      source: 'dsh',
      toolCall: {
        kind: 'shell',
        name: 'Bash',
        callId: 'call_2',
        arguments: { command: 'rm -rf build' },
        cwd: '/repo',
        justification: 'The user asked to clean build artifacts.',
      },
      delta: [
        { id: 'msg_1', kind: 'user', source: 'root_user', text: 'Clean up the build directory.' },
        { id: 'msg_2', kind: 'assistant', text: 'I will inspect it first.' },
      ],
      retainedUserInstructions: ['Do not touch migrations.'],
      isCompacted: false,
      runtime: {
        sandboxMode: 'workspace-write',
        approvalPolicy: 'on-request',
        network: 'restricted',
      },
      agent: {
        origin: 'main',
        delegationDepth: 0,
        agentName: 'lead',
        agentId: 'agent_1',
        rootSessionId: 'session_123',
      },
      workspace: { cwd: '/repo', gitBranch: 'feat/clean', gitHead: 'abc1234' },
      projectInstructions: [{ path: '/repo/AGENTS.md', text: 'Confirm before deletion.' }],
    });
  });

  it('omits optional incremental sections when no delta evidence is given', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await client.evaluateToolCall({ name: 'read_file', conversationId: 'conv_read' });

    const [, init] = fetchMock.mock.calls[0]!;
    const envelope = JSON.parse(String(init?.body));
    expect(envelope).not.toHaveProperty('conversation');
    expect(envelope).not.toHaveProperty('sessionId');
    expect(envelope).not.toHaveProperty('delta');
    expect(envelope).not.toHaveProperty('cursor');
    expect(envelope).not.toHaveProperty('retainedUserInstructions');
    expect(envelope).not.toHaveProperty('isCompacted');
    expect(envelope).not.toHaveProperty('runtime');
    expect(envelope).not.toHaveProperty('agent');
    expect(envelope).not.toHaveProperty('workspace');
    expect(envelope).not.toHaveProperty('projectInstructions');
  });

  it('projects the snake_case response to camelCase', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const result = await client.evaluateToolCall({ name: 'bash', conversationId: 'conv_default' });

    expect(result.evaluationId).toBe('rev_01J9Z8Y6R7Q3M2V5');
    expect(result.status).toBe('completed');
    expect(result.cursor).toBe('cur_01J9Z8');
    expect(result.decision).toBe('ask');
    expect(result.mode).toBe('enforce');
    expect(result.callId).toBe('call_2');
    expect(result.actionHash).toBe('sha256:9f2c4e');
    expect(result.matched).toBe(true);
    expect(result.wouldBlock).toBe(false);
    expect(result.wouldAsk).toBe(true);
    expect(result.decisionSource).toBe('model');
    expect(result.durationMs).toBe(842);
    expect(result.assessment).toEqual({
      outcome: 'deny',
      riskLevel: 'medium',
      userAuthorization: 'low',
      pDeny: 62,
      rationale: 'The command removes a directory without confirming its contents.',
    });
    expect(result.rule).toMatchObject({
      pluginId: 'provon.guard.action-authorization',
      policyId: 'default',
      action: 'block',
      direction: 'output',
      category: 'authorization',
    });
    expect(result.failure).toBeNull();
    expect(result.notEvaluatedReason).toBeUndefined();
    expect(result.raw).toEqual(successBody);
  });

  it('projects failure and notEvaluatedReason fields', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        evaluationId: 'rev_2',
        status: 'timed_out',
        cursor: null,
        decision: 'ask',
        mode: 'enforce',
        callId: 'call_9',
        actionHash: 'sha256:z',
        matched: false,
        wouldBlock: false,
        wouldAsk: false,
        decisionSource: 'fallback',
        assessment: null,
        rule: null,
        reason: 'Guardrail review exceeded the deadline.',
        failure: { kind: 'timeout', retryable: true, message: 'deadline' },
        durationMs: 7001,
        notEvaluatedReason: 'missing_transcript',
      }),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const result = await client.evaluateToolCall({ name: 'bash', conversationId: 'conv_default' });
    expect(result.status).toBe('timed_out');
    expect(result.cursor).toBeNull();
    expect(result.decisionSource).toBe('fallback');
    expect(result.failure).toEqual({ kind: 'timeout', retryable: true, message: 'deadline' });
    expect(result.notEvaluatedReason).toBe('missing_transcript');
  });
});

describe('Provon.evaluate raw envelope', () => {
  it('sends the assembled envelope unchanged', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const envelope = {
      stage: 'tool_call_pre' as const,
      conversationId: 'conv_raw',
      source: 'claude' as const,
      toolCall: { kind: 'mcp' as const, name: 'mcp__srv__tool' },
    };
    await client.evaluate(envelope);

    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual(envelope);
  });
});

describe('buildGuardrailEvaluationRequest incremental contract', () => {
  it('omits cursor on the first request and carries only the delta', () => {
    const envelope = buildGuardrailEvaluationRequest({
      name: 'bash',
      conversationId: 'conv_1',
      delta: [{ id: 'e1', role: 'user', content: 'List files.' }],
    });

    expect(envelope.conversationId).toBe('conv_1');
    expect(envelope.cursor).toBeUndefined();
    expect(envelope.delta).toEqual([
      { id: 'e1', kind: 'user', source: 'root_user', text: 'List files.' },
    ]);
    expect(envelope).not.toHaveProperty('conversation');
    expect(envelope).not.toHaveProperty('sessionId');
  });

  it('passes the previous cursor through and forwards stable entry ids', () => {
    const envelope = buildGuardrailEvaluationRequest({
      name: 'bash',
      conversationId: 'conv_1',
      cursor: 'cur_next',
      delta: [
        { id: 'e2', role: 'assistant', content: 'Done.' },
        { role: 'user', content: 'Now remove it.' },
      ],
      retainedUserInstructions: ['Keep migrations.'],
      isCompacted: true,
    });

    expect(envelope.cursor).toBe('cur_next');
    expect(envelope.delta).toEqual([
      { id: 'e2', kind: 'assistant', text: 'Done.' },
      { kind: 'user', source: 'root_user', text: 'Now remove it.' },
    ]);
    expect(envelope.retainedUserInstructions).toEqual(['Keep migrations.']);
    expect(envelope.isCompacted).toBe(true);
  });

  it('maps a friendly message id onto the wire entry', () => {
    expect(toTranscriptEntry({ id: 'm_1', role: 'user', content: 'hi' })).toEqual({
      id: 'm_1',
      kind: 'user',
      source: 'root_user',
      text: 'hi',
    });
    expect(toTranscriptEntry({ role: 'assistant', content: 'hello' })).toEqual({
      kind: 'assistant',
      text: 'hello',
    });
  });
});

describe('Provon error handling', () => {
  it('reads the canonical error.details.field shape from a 400 response', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: 'INVALID_REQUEST',
            message: 'toolCall.kind must be one of shell, ...',
            details: { field: 'toolCall.kind' },
          },
        },
        { status: 400 },
      ),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await expect(
      client.evaluateToolCall({ name: 'bash', conversationId: 'conv_default' }),
    ).rejects.toMatchObject({
      name: 'ProvonError',
      code: 'INVALID_REQUEST',
      status: 400,
      field: 'toolCall.kind',
      message: 'toolCall.kind must be one of shell, ...',
    });
  });

  it('reads the flat { code, message } error shape from a 401 response', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: 'UNAUTHORIZED', message: 'Invalid API key.' }, { status: 401 }),
    );
    const client = new Provon({ apiKey: 'bad', fetch: fetchMock });

    const error = await client
      .evaluateToolCall({ name: 'bash', conversationId: 'conv_default' })
      .then(
        () => {
          throw new Error('expected rejection');
        },
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(ProvonError);
    expect(error).toMatchObject({ code: 'UNAUTHORIZED', status: 401, message: 'Invalid API key.' });
  });

  it('reads error.field on the nested error object', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'INVALID_REQUEST', message: 'bad cwd', field: 'toolCall.cwd' } },
        { status: 400 },
      ),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await expect(
      client.evaluateToolCall({ name: 'bash', conversationId: 'conv_default' }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      field: 'toolCall.cwd',
    });
  });

  it('falls back to HTTP_<status> when the error body has no code', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(new Response('boom', { status: 502 }));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await expect(
      client.evaluateToolCall({ name: 'bash', conversationId: 'conv_default' }),
    ).rejects.toMatchObject({
      code: 'HTTP_502',
      status: 502,
    });
  });

  it('wraps network failures as network_error', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const error = await client
      .evaluateToolCall({ name: 'bash', conversationId: 'conv_default' })
      .then(
        () => {
          throw new Error('expected rejection');
        },
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(ProvonError);
    expect((error as ProvonError).code).toBe('network_error');
    expect((error as ProvonError).cause).toBeInstanceOf(TypeError);
  });

  it('times out with code timeout and aborts the request signal', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>(() => {
          // Never resolves; the client timeout must abort and reject.
        }),
    );
    const client = new Provon({
      apiKey: 'key',
      timeoutMs: 20,
      fetch: fetchMock,
    });

    const pending = client.evaluateToolCall({ name: 'bash', conversationId: 'conv_default' });
    const signal = fetchMock.mock.calls[0]![1]?.signal;
    await expect(pending).rejects.toMatchObject({ code: 'timeout' });
    expect(signal?.aborted).toBe(true);
  });

  it('rejects an empty apiKey at construction', () => {
    expect(() => new Provon({ apiKey: '' })).toThrow(ProvonError);
  });

  it('normalizes a trailing slash on baseUrl', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({
      apiKey: 'key',
      baseUrl: 'https://staging.provon.dev/',
      fetch: fetchMock,
    });

    await client.evaluateToolCall({ name: 'bash', conversationId: 'conv_default' });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://staging.provon.dev/v1/eval');
  });
});
