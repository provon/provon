import { afterEach, describe, expect, it, vi } from 'vitest';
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ProvonClient', () => {
  it('sends the DSH-shaped pre-tool-use evaluation request', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        decision: 'deny',
        mode: 'enforce',
        matched: true,
        wouldBlock: true,
        rule: { pluginId: 'secret-access', action: 'block' },
        reason: 'reads a secret',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const evaluation = await client().evaluate({
      toolName: 'Bash',
      arguments: { command: 'cat ~/.ssh/id_rsa' },
      sessionId: 'session-1',
      cwd: '/workspace',
    });

    expect(evaluation).toMatchObject({
      decision: 'deny',
      mode: 'enforce',
      rule: { pluginId: 'secret-access', action: 'block' },
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.provon.dev/v1/guardrails/evaluate');
    const body = JSON.parse(String(init.body)) as {
      stage: string;
      source: string;
      sessionId: string;
      body: { messages: Array<{ tool_calls: Array<{ function: { name: string } }> }> };
    };
    expect(body.stage).toBe('pre_tool_use');
    expect(body.source).toBe('dsh');
    expect(body.sessionId).toBe('session-1');
    expect(body.body.messages[0]?.tool_calls[0]?.function.name).toBe('Bash');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer test-key');
    expect(headers['x-provon-project-id']).toBe('project-1');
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
