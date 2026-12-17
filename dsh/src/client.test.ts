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
  it('sends the pre-tool-use evidence envelope', async () => {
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
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const evaluation = await client().evaluate({
      toolName: 'Bash',
      arguments: { command: 'cat ~/.ssh/id_rsa' },
      sessionId: 'session-1',
      cwd: '/workspace',
      conversation: {
        transcript: [
          { kind: 'user', source: 'root_user', text: 'Show me the deploy script.' },
          { kind: 'tool_call', callId: 'call_1', name: 'Read', arguments: { path: 'deploy.sh' } },
          { kind: 'tool_output', callId: 'call_1', text: 'set -e', isError: false },
        ],
        retainedUserInstructions: [],
        isCompacted: false,
        transcriptTruncated: false,
      },
    });

    expect(evaluation).toMatchObject({
      decision: 'deny',
      status: 'completed',
      mode: 'enforce',
      rule: { pluginId: 'secret-access', action: 'block' },
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.provon.dev/v1/eval');
    const body = JSON.parse(String(init.body)) as {
      stage: string;
      source: string;
      sessionId: string;
      conversation: { transcript: Array<Record<string, unknown>> };
      toolCall: { kind: string; name: string; arguments: unknown; cwd: string };
      workspace: { cwd: string };
    };
    expect(body.stage).toBe('tool_call_pre');
    expect(body.source).toBe('dsh');
    expect(body.sessionId).toBe('session-1');
    expect(body.conversation.transcript).toEqual([
      { kind: 'user', source: 'root_user', text: 'Show me the deploy script.' },
      { kind: 'tool_call', callId: 'call_1', name: 'Read', arguments: { path: 'deploy.sh' } },
      { kind: 'tool_output', callId: 'call_1', text: 'set -e', isError: false },
    ]);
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

    await client.evaluate({ toolName: 'Bash', arguments: { command: 'ls' } });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.provon.dev/v1/eval');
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

    const evaluation = await client().evaluate({ toolName: 'Bash', arguments: {} });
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

    const evaluation = await client().evaluate({ toolName: 'Bash', arguments: { command: 'ls' } });

    expect(evaluation).toMatchObject({
      decision: 'deny',
      status: 'failed',
      wouldBlock: true,
      reason: 'Provon guard returned a decision for a different action.',
    });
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

    await client().evaluate({ toolName: 'web_search', arguments: { query: 'provon guards' } });
    await client().evaluate({ toolName: 'mcp__github__search', arguments: { q: 'provon' } });
    await client().evaluate({ toolName: 'TodoWrite', arguments: { url: 'https://example.com' } });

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

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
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
