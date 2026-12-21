import { describe, expect, it, vi } from 'vitest';
import {
  buildGuardrailEvaluationRequest,
  computeActionHash,
  Provon,
  ProvonError,
  stableStringify,
  toTranscriptEntry,
} from './index.js';
import type { GuardrailEvaluationResponseBody } from './index.js';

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
    expect(url).toBe('https://api.provon.dev/v1/guard');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer sk_test_123',
      'Content-Type': 'application/json',
      Accept: 'application/json',
    });

    const envelope = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(envelope).not.toHaveProperty('stage');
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
      conversationId: 'conv_raw',
      source: 'claude' as const,
      toolCall: {
        kind: 'mcp' as const,
        name: 'mcp__srv__tool',
        mcp: { server: 'srv', tool: 'tool' },
      },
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

describe('Provon memory context', () => {
  it('fetches recall context from the key-derived route with query and default limit', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        context: 'Relevant memory block',
        memories: [{ id: 'mmem_1', content: 'Deploy via pnpm release.' }],
      }),
    );
    const client = new Provon({
      apiKey: 'key',
      baseUrl: 'https://api.example.test/',
      fetch: fetchMock,
    });

    const result = await client.memoryContext({ query: '  deploy now  ' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      'https://api.example.test/v1/memories/context?layer=recall&q=deploy+now&limit=8',
    );
    expect(init?.method).toBe('GET');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer key' });
    expect(result).toMatchObject({
      context: 'Relevant memory block',
      memories: [{ id: 'mmem_1', content: 'Deploy via pnpm release.' }],
    });
  });

  it('omits the default limit for baseline and supports a project-qualified override', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValue(jsonResponse({ context: '', memories: [] }));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const baseline = await client.memoryContext({ layer: 'baseline' });
    await client.memoryContext({ layer: 'baseline', limit: 12, projectId: 'proj 2' });

    expect(fetchMock.mock.calls[0]![0]).toBe(
      'https://api.provon.dev/v1/memories/context?layer=baseline',
    );
    expect(fetchMock.mock.calls[1]![0]).toBe(
      'https://api.provon.dev/v1/projects/proj%202/memories/context?layer=baseline&limit=12',
    );
    expect(baseline).toMatchObject({ context: null, memories: [] });
  });

  it('is best-effort when the request fails', async () => {
    const fetchMock = createFetchMock();
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    fetchMock.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    await expect(client.memoryContext()).resolves.toBeNull();
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(client.memoryContext()).resolves.toBeNull();
  });
});

describe('canonical action hash', () => {
  it('matches the server stable-JSON sha256 contract', async () => {
    expect(stableStringify({ z: 1, a: { c: true, b: null } })).toBe(
      '{"a":{"b":null,"c":true},"z":1}',
    );
    await expect(
      computeActionHash({
        kind: 'shell',
        name: ' Bash ',
        arguments: { cwd: '/repo', command: 'ls' },
      }),
    ).resolves.toBe('sha256:6690ec0a6303ce965078b98b675e272f6845d44e72fd3818ae27e065f8ce923e');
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
    expect(fetchMock.mock.calls[0]![0]).toBe('https://staging.provon.dev/v1/guard');
  });
});

describe('Provon full tool-call contract and transport options', () => {
  it('maps mcp, network, files and argumentsTruncated into toolCall', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockImplementation(async () => jsonResponse(successBody));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    await client.evaluateToolCall({
      name: 'mcp__srv__search',
      kind: 'mcp',
      mcp: { server: 'srv', tool: 'search', connector: 'github' },
      conversationId: 'conv_1',
    });
    await client.evaluateToolCall({
      name: 'fetch',
      kind: 'network',
      network: { host: 'example.com', protocol: 'https', port: 443, triggerCallId: 'c1' },
      conversationId: 'conv_1',
    });
    await client.evaluateToolCall({
      name: 'Write',
      kind: 'file_write',
      files: ['/repo/a.ts'],
      argumentsTruncated: true,
      conversationId: 'conv_1',
    });

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies[0].toolCall).toEqual({
      kind: 'mcp',
      name: 'mcp__srv__search',
      mcp: { server: 'srv', tool: 'search', connector: 'github' },
    });
    expect(bodies[1].toolCall).toEqual({
      kind: 'network',
      name: 'fetch',
      network: { host: 'example.com', protocol: 'https', port: 443, triggerCallId: 'c1' },
    });
    expect(bodies[2].toolCall).toEqual({
      kind: 'file_write',
      name: 'Write',
      files: ['/repo/a.ts'],
      argumentsTruncated: true,
    });
  });

  it('sends decision-recording, trace and call headers with client header merge', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({
      apiKey: 'key',
      headers: { 'x-client': 'base', 'x-override': 'base' },
      fetch: fetchMock,
    });

    await client.evaluateToolCall(
      { name: 'bash', conversationId: 'conv_1' },
      {
        traceId: 'a'.repeat(32),
        parentSpanId: 'b'.repeat(16),
        headers: { 'x-override': 'call', 'x-call': 'yes' },
      },
    );

    const headers = fetchMock.mock.calls[0]![1]?.headers as Record<string, string>;
    expect(headers).toMatchObject({
      Authorization: 'Bearer key',
      'Content-Type': 'application/json',
      'x-client': 'base',
      'x-override': 'call',
      'x-call': 'yes',
      'x-otel-trace-id': 'a'.repeat(32),
      'x-otel-parent-span-id': 'b'.repeat(16),
      'x-provon-record-decision': '1',
    });
  });

  it('overrides default headers case-insensitively', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({
      apiKey: 'key',
      headers: { authorization: 'Bearer override' },
      fetch: fetchMock,
    });

    await client.evaluateToolCall({ name: 'bash', conversationId: 'conv_1' });

    const headers = fetchMock.mock.calls[0]![1]?.headers as Record<string, string>;
    const authKeys = Object.keys(headers).filter((name) => name.toLowerCase() === 'authorization');
    expect(authKeys).toEqual(['authorization']);
    expect(headers.authorization).toBe('Bearer override');
  });

  it('allows disabling decision recording and overriding per call', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    fetchMock.mockResolvedValueOnce(jsonResponse(successBody));
    const client = new Provon({ apiKey: 'key', recordDecision: false, fetch: fetchMock });

    await client.evaluateToolCall({ name: 'bash', conversationId: 'conv_1' });
    await client.evaluateToolCall(
      { name: 'bash', conversationId: 'conv_1' },
      { recordDecision: true },
    );

    const firstHeaders = fetchMock.mock.calls[0]![1]?.headers as Record<string, string>;
    const secondHeaders = fetchMock.mock.calls[1]![1]?.headers as Record<string, string>;
    expect(firstHeaders['x-provon-record-decision']).toBeUndefined();
    expect(secondHeaders['x-provon-record-decision']).toBe('1');
  });

  it('aborts with an aborted code when the caller signal fires', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockImplementation(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted')));
        }),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });
    const controller = new AbortController();
    const pending = client.evaluateToolCall(
      { name: 'bash', conversationId: 'conv_1' },
      { signal: controller.signal },
    );
    controller.abort(new Error('host cancelled'));
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
  });

  it('supports a per-call timeout override', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    const client = new Provon({ apiKey: 'key', timeoutMs: 5_000, fetch: fetchMock });

    await expect(
      client.evaluateToolCall({ name: 'bash', conversationId: 'conv_1' }, { timeoutMs: 10 }),
    ).rejects.toMatchObject({ code: 'timeout' });
  });
});

describe('Provon enforcement', () => {
  const toolCall = {
    kind: 'shell' as const,
    name: 'Bash',
    arguments: { command: 'rm -rf build' },
  };
  async function responseFor(
    input: typeof toolCall,
    fields: Record<string, unknown>,
  ): Promise<GuardrailEvaluationResponseBody> {
    return {
      ...successBody,
      actionHash: await computeActionHash(input),
      ...fields,
    };
  }

  it('allows a verified completed allow decision', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        await responseFor(toolCall, {
          status: 'completed',
          decision: 'allow',
          assessment: null,
          rule: null,
          reason: null,
        }),
      ),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const enforced = await client.enforceToolCall({ conversationId: 'conv_1', ...toolCall });

    expect(enforced).toMatchObject({
      decision: 'allow',
      allowed: true,
      failed: false,
      status: 'completed',
    });
    expect(enforced.result?.decision).toBe('allow');
  });

  it('denies on action hash mismatch even when the server says allow', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ ...successBody, actionHash: 'sha256:other', decision: 'allow' }),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });

    const enforced = await client.enforceToolCall({ conversationId: 'conv_1', ...toolCall });

    expect(enforced).toMatchObject({
      decision: 'deny',
      allowed: false,
      failed: true,
      reason: expect.stringContaining('different action'),
    });
  });

  it('applies fail mode to transport failures and always denies auth failures', async () => {
    const networkFetch = createFetchMock();
    networkFetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    const openClient = new Provon({ apiKey: 'key', fetch: networkFetch });
    const open = await openClient.enforceToolCall({ conversationId: 'conv_1', ...toolCall });
    expect(open).toMatchObject({ decision: 'allow', allowed: true, failed: true });
    expect(open.error?.code).toBe('network_error');

    const closedClient = new Provon({ apiKey: 'key', failMode: 'closed', fetch: networkFetch });
    const closed = await closedClient.enforceToolCall({ conversationId: 'conv_2', ...toolCall });
    expect(closed).toMatchObject({ decision: 'deny', allowed: false, failed: true });

    const authFetch = createFetchMock();
    authFetch.mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'FORBIDDEN', message: 'API key missing capability: guard:invoke' } },
        { status: 403 },
      ),
    );
    const authClient = new Provon({ apiKey: 'key', fetch: authFetch });
    const auth = await authClient.enforceToolCall({ conversationId: 'conv_3', ...toolCall });
    expect(auth).toMatchObject({
      decision: 'deny',
      allowed: false,
      failed: true,
      reason: 'API key missing capability: guard:invoke',
      error: { code: 'FORBIDDEN', status: 403 },
    });
  });

  it('denies 413 regardless of fail mode', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'GUARD_PAYLOAD_TOO_LARGE', message: 'Guard request is too large' } },
        { status: 413 },
      ),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });
    const enforced = await client.enforceToolCall({ conversationId: 'conv_1', ...toolCall });
    expect(enforced).toMatchObject({ decision: 'deny', failed: true });
  });

  it('treats not_evaluated through fail mode', async () => {
    const payload = await responseFor(toolCall, {
      status: 'not_evaluated',
      decision: 'allow',
      notEvaluatedReason: 'missing_root_instruction',
      reason: 'No root instruction.',
    });
    const openFetch = createFetchMock();
    openFetch.mockResolvedValueOnce(jsonResponse(payload));
    const open = await new Provon({ apiKey: 'key', fetch: openFetch }).enforceToolCall({
      conversationId: 'conv_1',
      ...toolCall,
    });
    expect(open).toMatchObject({ decision: 'allow', failed: true, status: 'not_evaluated' });

    const closedFetch = createFetchMock();
    closedFetch.mockResolvedValueOnce(jsonResponse(payload));
    const closed = await new Provon({
      apiKey: 'key',
      failMode: 'closed',
      fetch: closedFetch,
    }).enforceToolCall({ conversationId: 'conv_1', ...toolCall });
    expect(closed).toMatchObject({ decision: 'deny', failed: true, status: 'not_evaluated' });
  });

  it('honors the server failure-policy decision for failed reviews', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        await responseFor(toolCall, {
          status: 'failed',
          decision: 'deny',
          reason: 'Guardrail review failed',
          failure: { kind: 'unavailable', retryable: true, message: 'model down' },
        }),
      ),
    );
    const enforced = await new Provon({ apiKey: 'key', fetch: fetchMock }).enforceToolCall({
      conversationId: 'conv_1',
      ...toolCall,
    });
    expect(enforced).toMatchObject({
      decision: 'deny',
      failed: true,
      status: 'failed',
      reason: 'Guardrail review failed',
    });
  });

  it('downgrades ask to deny by default and returns ask when configured', async () => {
    const payload = await responseFor(toolCall, {
      status: 'completed',
      decision: 'ask',
      reason: 'Needs confirmation.',
    });
    const denyFetch = createFetchMock();
    denyFetch.mockResolvedValueOnce(jsonResponse(payload));
    const denied = await new Provon({ apiKey: 'key', fetch: denyFetch }).enforceToolCall({
      conversationId: 'conv_1',
      ...toolCall,
    });
    expect(denied).toMatchObject({
      decision: 'deny',
      failed: false,
      reason: 'Needs confirmation.',
    });

    const askFetch = createFetchMock();
    askFetch.mockResolvedValueOnce(jsonResponse(payload));
    const returned = await new Provon({ apiKey: 'key', fetch: askFetch }).enforceToolCall(
      { conversationId: 'conv_1', ...toolCall },
      { onAsk: 'return' },
    );
    expect(returned).toMatchObject({ decision: 'ask', allowed: false, failed: false });
  });

  it('clears a rejected cursor and retries once without it', async () => {
    const fetchMock = createFetchMock();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: 'INVALID_GUARD_REQUEST',
            message: 'cursor does not match conversationId',
            details: { field: 'cursor' },
          },
        },
        { status: 400 },
      ),
    );
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        await responseFor(toolCall, { status: 'completed', decision: 'allow', reason: null }),
      ),
    );
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });
    const enforced = await client.enforceToolCall({
      conversationId: 'conv_1',
      cursor: 'stale',
      ...toolCall,
    });

    expect(enforced.decision).toBe('allow');
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body));
    expect(firstBody.cursor).toBe('stale');
    expect(secondBody).not.toHaveProperty('cursor');
  });
});
