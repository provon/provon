import { describe, expect, it, vi } from 'vitest';
import { Provon, ProvonError } from './index.js';
import type { GuardrailEvaluationResponseBody } from './types.js';

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

const successBody: GuardrailEvaluationResponseBody = {
  review_id: 'rev_01J9Z8Y6R7Q3M2V5',
  status: 'completed',
  decision: 'ask',
  mode: 'enforce',
  call_id: 'call_2',
  action_hash: 'sha256:9f2c4e',
  matched: true,
  would_block: false,
  would_ask: true,
  decision_source: 'model',
  assessment: {
    outcome: 'deny',
    risk_level: 'medium',
    user_authorization: 'low',
    p_deny: 62,
    rationale: 'The command removes a directory without confirming its contents.',
  },
  rule: {
    plugin_id: 'provon.guard.action-authorization',
    policy_id: 'default',
    action: 'block',
    direction: 'output',
    category: 'authorization',
  },
  reason: 'Action authorization requires confirmation.',
  failure: null,
  duration_ms: 842,
};

function createFetchMock() {
  return vi.fn<typeof fetch>();
}

describe('Provon.evaluateToolCall', () => {
  it('posts the default envelope with auth and JSON headers', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({ apiKey: 'sk_test_123', fetch: fetchMock });

    await client.evaluateToolCall({ name: 'bash' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.provon.dev/v1/guardrails/evaluate');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer sk_test_123',
      'Content-Type': 'application/json',
      Accept: 'application/json',
    });

    const envelope = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(envelope.stage).toBe('pre_tool_use');
    expect(envelope.pending_tool_call).toEqual({ kind: 'native_tool', name: 'bash' });
  });

  it('maps the friendly input onto the snake_case envelope', async () => {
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
      sessionId: 'session_123',
      source: 'dsh',
      transcript: [
        { role: 'user', content: 'Clean up the build directory.' },
        { role: 'assistant', content: 'I will inspect it first.' },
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
      stage: 'pre_tool_use',
      source: 'dsh',
      session_id: 'session_123',
      pending_tool_call: {
        kind: 'shell',
        name: 'Bash',
        call_id: 'call_2',
        arguments: { command: 'rm -rf build' },
        cwd: '/repo',
        justification: 'The user asked to clean build artifacts.',
      },
      conversation: {
        transcript: [
          { kind: 'user', source: 'root_user', text: 'Clean up the build directory.' },
          { kind: 'assistant', text: 'I will inspect it first.' },
        ],
        retained_user_instructions: ['Do not touch migrations.'],
        is_compacted: false,
      },
      runtime: {
        sandbox_mode: 'workspace-write',
        approval_policy: 'on-request',
        network: 'restricted',
      },
      agent: {
        origin: 'main',
        delegation_depth: 0,
        agent_name: 'lead',
        agent_id: 'agent_1',
        root_session_id: 'session_123',
      },
      workspace: { cwd: '/repo', git_branch: 'feat/clean', git_head: 'abc1234' },
      project_instructions: [{ path: '/repo/AGENTS.md', text: 'Confirm before deletion.' }],
    });
  });

  it('omits optional conversation sections when no conversation evidence is given', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await client.evaluateToolCall({ name: 'read_file' });

    const [, init] = fetchMock.mock.calls[0]!;
    const envelope = JSON.parse(String(init?.body));
    expect(envelope).not.toHaveProperty('conversation');
    expect(envelope).not.toHaveProperty('runtime');
    expect(envelope).not.toHaveProperty('agent');
    expect(envelope).not.toHaveProperty('workspace');
    expect(envelope).not.toHaveProperty('project_instructions');
  });

  it('projects the snake_case response to camelCase', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const result = await client.evaluateToolCall({ name: 'bash' });

    expect(result.reviewId).toBe('rev_01J9Z8Y6R7Q3M2V5');
    expect(result.status).toBe('completed');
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

  it('projects failure and not_evaluated_reason fields', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        review_id: 'rev_2',
        status: 'timed_out',
        decision: 'ask',
        mode: 'enforce',
        call_id: 'call_9',
        action_hash: 'sha256:z',
        matched: false,
        would_block: false,
        would_ask: false,
        decision_source: 'fallback',
        assessment: null,
        rule: null,
        reason: 'Guardrail review exceeded the deadline.',
        failure: { kind: 'timeout', retryable: true, message: 'deadline' },
        duration_ms: 7001,
        not_evaluated_reason: 'missing_transcript',
      }),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const result = await client.evaluateToolCall({ name: 'bash' });
    expect(result.status).toBe('timed_out');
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
      stage: 'pre_tool_use' as const,
      source: 'claude' as const,
      pending_tool_call: { kind: 'mcp' as const, name: 'mcp__srv__tool' },
    };
    await client.evaluate(envelope);

    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual(envelope);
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
            message: 'pending_tool_call.kind must be one of shell, ...',
            details: { field: 'pending_tool_call.kind' },
          },
        },
        { status: 400 },
      ),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await expect(client.evaluateToolCall({ name: 'bash' })).rejects.toMatchObject({
      name: 'ProvonError',
      code: 'INVALID_REQUEST',
      status: 400,
      field: 'pending_tool_call.kind',
      message: 'pending_tool_call.kind must be one of shell, ...',
    });
  });

  it('reads the flat { code, message } error shape from a 401 response', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: 'UNAUTHORIZED', message: 'Invalid API key.' }, { status: 401 }),
    );
    const client = new Provon({ apiKey: 'bad', fetch: fetchMock });

    const error = await client.evaluateToolCall({ name: 'bash' }).then(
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
        { error: { code: 'INVALID_REQUEST', message: 'bad cwd', field: 'pending_tool_call.cwd' } },
        { status: 400 },
      ),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await expect(client.evaluateToolCall({ name: 'bash' })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      field: 'pending_tool_call.cwd',
    });
  });

  it('falls back to HTTP_<status> when the error body has no code', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(new Response('boom', { status: 502 }));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await expect(client.evaluateToolCall({ name: 'bash' })).rejects.toMatchObject({
      code: 'HTTP_502',
      status: 502,
    });
  });

  it('wraps network failures as network_error', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const error = await client.evaluateToolCall({ name: 'bash' }).then(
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
    const client = new Provon({ apiKey: 'key', timeoutMs: 20, fetch: fetchMock });

    const pending = client.evaluateToolCall({ name: 'bash' });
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

    await client.evaluateToolCall({ name: 'bash' });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://staging.provon.dev/v1/guardrails/evaluate');
  });
});
