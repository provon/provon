import { afterEach, describe, expect, it, vi } from 'vitest';
import { actionHash } from '@provon/guardrails/agent-tool-evidence';
import type { PendingToolAction } from '@provon/guardrails/types';
import { ProvonClient } from './client.js';
import { makeSpan } from './otel.js';

function client(): ProvonClient {
  return new ProvonClient({
    apiOrigin: 'https://api.provon.dev',
    otelOrigin: 'https://otel.provon.dev/v1',
    apiKey: 'test-key',
    projectId: 'project-1',
    guardTimeoutMs: 3000,
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Decision response that echoes the action hash of the request it received, so
 * a test only exercises the scenario it declares.
 */
function echoResponse(fields: Record<string, unknown>) {
  return async (_url: string, init?: { body?: string }) => {
    const request = JSON.parse(String(init?.body)) as {
      toolCall: { kind: string; name: string; arguments: unknown };
    };
    const pending = request.toolCall;
    const action: PendingToolAction = {
      kind: pending.kind as PendingToolAction['kind'],
      name: pending.name,
      arguments: pending.arguments,
      argumentsTruncated: false,
    };
    return jsonResponse({ actionHash: await actionHash(action), ...fields });
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ProvonClient', () => {
  it('sends the incremental tool-call-pre envelope', async () => {
    const fetchMock = vi.fn(
      echoResponse({
        status: 'completed',
        decision: 'deny',
        mode: 'enforce',
        matched: true,
        wouldBlock: false,
        wouldAsk: false,
        decisionSource: 'rule',
        assessment: null,
        rule: { pluginId: 'secret-access', action: 'block' },
        reason: 'reads a secret',
        failure: null,
        cursor: 'cursor-1',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const delta = [
      {
        id: 'entry-1',
        kind: 'user' as const,
        source: 'root_user' as const,
        text: 'Show me the deploy script.',
      },
      {
        id: 'entry-2',
        kind: 'tool_call' as const,
        callId: 'call_1',
        name: 'Read',
        arguments: { path: 'deploy.sh' },
      },
      {
        id: 'entry-3',
        kind: 'tool_output' as const,
        callId: 'call_1',
        text: 'set -e',
        isError: false,
      },
    ];
    const evaluation = await client().evaluate({
      toolName: 'Bash',
      arguments: { command: 'cat ~/.ssh/id_rsa' },
      conversationId: 'session-1',
      cursor: 'cursor-0',
      delta,
      retainedUserInstructions: ['Show me the deploy script.'],
      isCompacted: false,
      cwd: '/workspace',
    });

    expect(evaluation).toMatchObject({
      decision: 'deny',
      status: 'completed',
      mode: 'enforce',
      rule: { pluginId: 'secret-access', action: 'block' },
      cursor: 'cursor-1',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.provon.dev/v1/guard');
    const body = JSON.parse(String(init.body)) as {
      source: string;
      conversationId: string;
      cursor: string;
      delta: Array<Record<string, unknown>>;
      retainedUserInstructions: string[];
      isCompacted?: boolean;
      toolCall: { kind: string; name: string; arguments: unknown; cwd: string };
      workspace: { cwd: string };
      sessionId?: string;
      conversation?: unknown;
    };
    expect(body).not.toHaveProperty('stage');
    expect(body.source).toBe('dsh');
    expect(body.conversationId).toBe('session-1');
    expect(body.cursor).toBe('cursor-0');
    expect(body.delta).toEqual(delta);
    expect(body.retainedUserInstructions).toEqual(['Show me the deploy script.']);
    // The cumulative legacy fields are gone for good.
    expect(body).not.toHaveProperty('sessionId');
    expect(body).not.toHaveProperty('conversation');
    expect(body.toolCall).toMatchObject({
      kind: 'shell',
      name: 'Bash',
      arguments: { command: 'cat ~/.ssh/id_rsa' },
      cwd: '/workspace',
    });
    expect(body.workspace).toEqual({ cwd: '/workspace' });
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer test-key');
    expect(headers['x-provon-project-id']).toBe('project-1');
  });

  it('omits the cursor on the first request and defaults delta to an empty array', async () => {
    const fetchMock = vi.fn(echoResponse({ decision: 'allow', cursor: null }));
    vi.stubGlobal('fetch', fetchMock);

    const evaluation = await client().evaluate({
      toolName: 'Bash',
      arguments: { command: 'ls' },
      conversationId: 'session-9',
    });

    expect(evaluation.cursor).toBeNull();
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(body.conversationId).toBe('session-9');
    expect(body.delta).toEqual([]);
    expect(body).not.toHaveProperty('cursor');
  });

  it('echoes the cursor returned by the previous response on the next request', async () => {
    let callIndex = 0;
    const fetchMock = vi.fn(async (_url: string, init?: { body?: string }) => {
      const request = JSON.parse(String(init?.body)) as {
        toolCall: { kind: string; name: string; arguments: unknown };
      };
      const action: PendingToolAction = {
        kind: request.toolCall.kind as PendingToolAction['kind'],
        name: request.toolCall.name,
        arguments: request.toolCall.arguments,
        argumentsTruncated: false,
      };
      callIndex += 1;
      return jsonResponse({
        actionHash: await actionHash(action),
        decision: 'allow',
        cursor: callIndex === 1 ? 'cursor-a' : 'cursor-b',
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const provon = client();

    const first = await provon.evaluate({
      toolName: 'Bash',
      arguments: { command: 'ls' },
      conversationId: 'session-1',
      delta: [{ id: 'e1', kind: 'user', source: 'root_user', text: 'list' }],
    });
    expect(first.cursor).toBe('cursor-a');

    await provon.evaluate({
      toolName: 'Bash',
      arguments: { command: 'rm -rf /' },
      conversationId: 'session-1',
      cursor: first.cursor,
      delta: [{ id: 'e2', kind: 'assistant', text: 'ok' }],
    });

    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]![1]!.body)) as {
      cursor: string;
      delta: Array<{ id: string }>;
    };
    expect(secondBody.cursor).toBe('cursor-a');
    expect(secondBody.delta.map((entry) => entry.id)).toEqual(['e2']);
  });

  it('keeps identical stable ids when the same delta is retried', async () => {
    const fetchMock = vi.fn(echoResponse({ decision: 'allow', cursor: 'cursor-1' }));
    vi.stubGlobal('fetch', fetchMock);
    const delta = [
      { id: 'call-1', kind: 'tool_call' as const, callId: 'call_1', name: 'Read', arguments: {} },
    ];

    const request = {
      toolName: 'Read',
      arguments: {},
      conversationId: 'session-1',
      delta,
    };
    await client().evaluate(request);
    await client().evaluate(request);

    const bodies = fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]!.body))) as Array<{
      delta: Array<{ id: string }>;
    }>;
    expect(bodies[0]!.delta).toEqual(bodies[1]!.delta);
    expect(bodies[0]!.delta[0]!.id).toBe('call-1');
  });

  it('evaluates before project discovery by deriving the project from the API key', async () => {
    const fetchMock = vi.fn(
      echoResponse({
        status: 'completed',
        decision: 'allow',
        mode: 'enforce',
        matched: false,
        wouldBlock: false,
        wouldAsk: false,
        decisionSource: 'none',
        assessment: null,
        rule: null,
        reason: null,
        failure: null,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const client = new ProvonClient({
      apiOrigin: 'https://api.provon.dev',
      otelOrigin: 'https://otel.provon.dev/v1',
      apiKey: 'test-key',
      guardTimeoutMs: 3000,
    });

    await client.evaluate({
      toolName: 'Bash',
      arguments: { command: 'ls' },
      conversationId: 'session-1',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.provon.dev/v1/guard');
    expect((init.headers as Record<string, string>)['x-provon-project-id']).toBeUndefined();
  });

  it('surfaces an ask decision with its assessment', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        echoResponse({
          status: 'completed',
          decision: 'ask',
          mode: 'enforce',
          matched: true,
          wouldBlock: false,
          wouldAsk: true,
          decisionSource: 'model',
          assessment: {
            outcome: 'ask',
            riskLevel: 'medium',
            userAuthorization: 'low',
            pDeny: 62,
            rationale: 'removes more than the user asked',
          },
          rule: { pluginId: 'provon.guard.action-authorization', action: 'ask' },
          reason: 'Action authorization requires confirmation.',
          failure: null,
        }),
      ),
    );

    const evaluation = await client().evaluate({
      toolName: 'Bash',
      arguments: {},
      conversationId: 'session-1',
    });
    expect(evaluation).toMatchObject({
      decision: 'ask',
      wouldAsk: true,
      assessment: { outcome: 'ask', pDeny: 62, riskLevel: 'medium' },
    });
  });

  it('denies a decision whose action hash does not match the reviewed action', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          actionHash: `sha256:${'0'.repeat(64)}`,
          status: 'completed',
          decision: 'allow',
          mode: 'enforce',
          matched: false,
          wouldBlock: false,
          wouldAsk: false,
          decisionSource: 'none',
          assessment: null,
          rule: null,
          reason: null,
          failure: null,
        }),
      ),
    );

    const evaluation = await client().evaluate({
      toolName: 'Bash',
      arguments: { command: 'ls' },
      conversationId: 'session-1',
    });

    expect(evaluation).toMatchObject({
      decision: 'deny',
      status: 'failed',
      wouldBlock: true,
      reason: 'Provon guard returned a decision for a different action.',
    });
  });

  it('rejects an unrecognized decision instead of treating it as allow', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(echoResponse({ status: 'completed', decision: 'maybe', mode: 'enforce' })),
    );

    await expect(
      client().evaluate({ toolName: 'Bash', arguments: { command: 'ls' }, conversationId: 's' }),
    ).rejects.toThrow(/unrecognized guard decision/);
  });

  it('rejects a missing decision field', async () => {
    vi.stubGlobal('fetch', vi.fn(echoResponse({ status: 'completed', mode: 'enforce' })));

    await expect(
      client().evaluate({ toolName: 'Bash', arguments: { command: 'ls' }, conversationId: 's' }),
    ).rejects.toThrow(/unrecognized guard decision/);
  });

  it('downgrades an action whose conditional target cannot be derived', async () => {
    const fetchMock = vi.fn(
      echoResponse({
        status: 'completed',
        decision: 'allow',
        mode: 'enforce',
        matched: false,
        wouldBlock: false,
        wouldAsk: false,
        decisionSource: 'none',
        assessment: null,
        rule: null,
        reason: null,
        failure: null,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await client().evaluate({
      toolName: 'web_search',
      arguments: { query: 'provon guards' },
      conversationId: 'session-1',
    });
    await client().evaluate({
      toolName: 'mcp__github__search',
      arguments: { q: 'provon' },
      conversationId: 'session-1',
    });
    await client().evaluate({
      toolName: 'TodoWrite',
      arguments: { url: 'https://example.com' },
      conversationId: 'session-1',
    });

    const [searchBody, mcpBody, nativeBody] = fetchMock.mock.calls.map((call) =>
      JSON.parse(String((call[1] as RequestInit).body)),
    ) as Array<{ toolCall: Record<string, unknown> }>;
    expect(searchBody!.toolCall).toMatchObject({
      kind: 'native_tool',
      name: 'web_search',
    });
    expect(searchBody!.toolCall).not.toHaveProperty('network');
    expect(mcpBody!.toolCall).toMatchObject({
      kind: 'mcp',
      name: 'mcp__github__search',
      mcp: { server: 'github', tool: 'search' },
    });
    expect(nativeBody!.toolCall).toMatchObject({ kind: 'native_tool' });
    expect(nativeBody!.toolCall).not.toHaveProperty('network');
  });

  it('uploads encoded spans to the OTLP trace endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await client().exportSpans([
      makeSpan({
        traceId: 'a'.repeat(32),
        spanId: 'b'.repeat(16),
        name: 'test',
        startMs: 1,
        endMs: 2,
        attributes: {},
        resourceAttributes: { 'service.name': 'deepseek-harness' },
      }),
    ]);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://otel.provon.dev/v1/traces');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer test-key');
    expect(headers['x-provon-project-id']).toBe('project-1');
    const body = JSON.parse(String(init.body)) as { resourceSpans: unknown[] };
    expect(body.resourceSpans).toHaveLength(1);
  });

  it('discovers the project behind the key', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse([{ id: 'project-1', slug: 'demo', name: 'Demo' }]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const probe = await client().probe();
    expect(probe).toEqual({ projectId: 'project-1', projectSlug: 'demo', projectName: 'Demo' });
  });

  it('surfaces authorization failures as a typed error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({}, 401)),
    );
    await expect(client().probe()).rejects.toMatchObject({ status: 401 });
  });
});

describe('ProvonClient.fetchMemoryContext', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requests the project context endpoint with query and auth headers', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ context: 'memory block', memories: [] }));
    vi.stubGlobal('fetch', fetchMock);

    const context = await client().fetchMemoryContext('  pnpm setup  ');
    expect(context).toBe('memory block');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/v1/projects/project-1/memories/context?');
    expect(url).toContain('q=pnpm+setup');
    expect(url).toContain('limit=8');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-key');
    expect((init.headers as Record<string, string>)['x-provon-project-id']).toBe('project-1');
  });

  it('returns null on an error status or empty context', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({}, 500)),
    );
    await expect(client().fetchMemoryContext('q')).resolves.toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ context: '   ' })),
    );
    await expect(client().fetchMemoryContext('q')).resolves.toBeNull();
  });

  it('returns null without a resolved project id', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const noProject = new ProvonClient({
      apiOrigin: 'https://api.provon.dev',
      otelOrigin: 'https://otel.provon.dev/v1',
      apiKey: 'k',
      guardTimeoutMs: 1000,
    });
    await expect(noProject.fetchMemoryContext('q')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
