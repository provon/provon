import { describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';
import type { AuthStore } from '../auth-store.js';

const testAuthStore: AuthStore = {
  configPath: () => '/tmp/provon-test-config.json',
  read: async () => null,
  write: async () => '/tmp/provon-test-config.json',
  remove: async () => undefined,
};

function recordRequests(
  requests: Request[],
  respond: (request: Request) => Response | Promise<Response>,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return respond(request);
  };
}

/** Join captured stdout chunks and parse the CLI JSON envelope. `JSON.parse`
 * yields `unknown`; each call site supplies its expected envelope type argument
 * and backs it with `toMatchObject`/equality assertions, so no `as unknown as`
 * or `never` cast masks a missing field. */
function jsonOutput<T extends Record<string, unknown>>(chunks: string[]): T {
  const parsed: unknown = JSON.parse(chunks.join(''));
  return parsed as T;
}

describe('provon gateway commands', () => {
  it('fetches a single provider key', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'gateway', 'providers', 'get', 'key-1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ key: { id: 'key-1' } })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/gateway/provider-keys/key-1/capabilities',
    );
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { key: { id: 'key-1' } },
    });
  });

  it('rotates a provider key without overriding the CLI credential', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'providers',
        'update',
        'key-1',
        '--upstream-api-key',
        'upstream-secret',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ key: { id: 'key-1' } })),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer sk_cli');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/gateway/provider-keys/key-1',
    );
    await expect(requests[0]!.json()).resolves.toEqual({ apiKey: 'upstream-secret' });
  });

  it('excludes disabled provider keys unless --include-disabled is passed', async () => {
    const requestedUrls: string[] = [];
    const respond = (request: Request) => {
      requestedUrls.push(request.url);
      return Response.json({ keys: [] });
    };

    expect(
      await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'gateway', 'providers', 'list'],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests([], respond),
          stdout: () => undefined,
          stderr: () => undefined,
        },
      ),
    ).toBe(0);
    expect(
      await runCli(
        [
          '--api-key',
          'sk_cli',
          '--project',
          'project_1',
          'gateway',
          'providers',
          'list',
          '--include-disabled',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests([], respond),
          stdout: () => undefined,
          stderr: () => undefined,
        },
      ),
    ).toBe(0);

    expect(new URL(requestedUrls[0]!).searchParams.get('includeDisabled')).toBe('false');
    expect(new URL(requestedUrls[1]!).searchParams.get('includeDisabled')).toBe('true');
  });

  it('shows gateway routing configuration', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'gateway', 'routing', 'get'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ config: { modelPolicies: [{ id: 'policy-1' }], autoRouter: {} } }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/gateway/settings');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { modelPolicies: [{ id: 'policy-1' }], autoRouter: {} },
    });
  });

  it('shows gateway observability configuration', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'gateway', 'observability', 'get'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ config: { observability: { traces: true } } }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/gateway/settings');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { observability: { traces: true } },
    });
  });

  it('configures a custom provider Responses bridge', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'providers',
        'create',
        '--provider',
        'internal-kimi',
        '--custom',
        '--display-name',
        'Internal Kimi',
        '--endpoint-url',
        'https://models.example/custom/chat',
        '--responses-mode',
        'bridge-chat-completions',
        '--upstream-api-key',
        'upstream-secret',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ key: { id: 'key-1' } })),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer sk_cli');
    await expect(requests[0]!.json()).resolves.toMatchObject({
      provider: 'internal-kimi',
      apiKey: 'upstream-secret',
      endpointConfig: {
        mode: 'exact-url',
        endpointUrls: { 'chat-completions': 'https://models.example/custom/chat' },
        endpointBridges: { responses: 'chat-completions' },
      },
    });
  });

  it('tests an exact custom provider endpoint', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'providers',
        'test',
        '--provider',
        'internal-kimi',
        '--endpoint-url',
        'https://models.example/custom/chat',
        '--model',
        'kimi-2.7-code',
        '--upstream-api-key',
        'upstream-secret',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ ok: true, status: 200 })),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer sk_cli');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/gateway/providers/test-connection',
    );
    await expect(requests[0]!.json()).resolves.toMatchObject({
      provider: 'internal-kimi',
      apiKey: 'upstream-secret',
      endpointConfig: {
        mode: 'exact-url',
        endpointUrls: { 'chat-completions': 'https://models.example/custom/chat' },
      },
      model: 'kimi-2.7-code',
    });
  });

  it('lists and matches project model prices', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'gateway', 'model-prices', 'list'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ models: [] })),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );
    expect(code).toBe(0);
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/model-prices');

    const matchCode = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'model-prices',
        'match',
        'gpt-5',
        '--provider',
        'openai',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ match: null })),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );
    expect(matchCode).toBe(0);
    const matchUrl = new URL(requests[1]!.url);
    expect(matchUrl.pathname).toBe('/v1/projects/project_1/model-price-matches');
    expect(Object.fromEntries(matchUrl.searchParams)).toEqual({
      model: 'gpt-5',
      providerId: 'openai',
    });
  });

  it('shows the guardrail profile', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'gateway', 'guardrails', 'get'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ schema: 'provon.guardrails/v1', mode: 'audit', rules: [] }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/gateway/guardrails');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { mode: 'audit', rules: [] },
    });
  });

  it('changes only the guardrail mode', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'guardrails',
        'set-mode',
        'audit',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, (request) =>
          request.method === 'GET'
            ? Response.json({
                schema: 'provon.guardrails/v1',
                mode: 'enforce',
                rules: [{ rule: 'pii', enabled: true, action: 'block', params: {} }],
              })
            : Response.json({ ok: true }),
        ),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.method).toBe('PUT');
    await expect(requests[1]!.json()).resolves.toMatchObject({
      schema: 'provon.guardrails/v1',
      mode: 'audit',
      rules: [{ rule: 'pii', enabled: true, action: 'block' }],
    });
  });

  it('replaces the guardrail profile from inline JSON', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'guardrails',
        'update',
        '{"schema":"provon.guardrails/v1","mode":"enforce","rules":[]}',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ ok: true })),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('PUT');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/gateway/guardrails');
    await expect(requests[0]!.json()).resolves.toMatchObject({
      schema: 'provon.guardrails/v1',
      mode: 'enforce',
      rules: [],
    });
  });

  it('adds a guardrail rule without dropping existing rules', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'guardrails',
        'rules',
        'add',
        'pii',
        '--action',
        'transform',
        '--params',
        '{"categories":["email"]}',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, (request) =>
          request.method === 'GET'
            ? Response.json({
                schema: 'provon.guardrails/v1',
                mode: 'enforce',
                rules: [{ rule: 'injection', enabled: true, action: 'block', params: {} }],
              })
            : Response.json({ ok: true }),
        ),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.method).toBe('PUT');
    await expect(requests[1]!.json()).resolves.toMatchObject({
      mode: 'enforce',
      rules: [
        { rule: 'injection', enabled: true, action: 'block' },
        {
          rule: 'pii',
          enabled: true,
          action: 'transform',
          params: { categories: ['email'] },
        },
      ],
    });
  });

  it('disables one guardrail rule and preserves the rest', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'guardrails',
        'rules',
        'disable',
        'pii',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, (request) =>
          request.method === 'GET'
            ? Response.json({
                schema: 'provon.guardrails/v1',
                mode: 'enforce',
                rules: [
                  { rule: 'pii', enabled: true, action: 'transform', params: {} },
                  { rule: 'injection', enabled: true, action: 'block', params: {} },
                ],
              })
            : Response.json({ ok: true }),
        ),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    await expect(requests[1]!.json()).resolves.toMatchObject({
      rules: [
        { rule: 'pii', enabled: false },
        { rule: 'injection', enabled: true },
      ],
    });
  });

  it('tests a sample against a candidate guardrail profile', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'guardrails',
        'test',
        '--direction',
        'input',
        '--sample',
        'hello',
        '--guardrails',
        '{"mode":"enforce","rules":[]}',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ results: [], preview: { outcome: 'passed' } }),
        ),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/gateway/guardrails/dry-run',
    );
    await expect(requests[0]!.json()).resolves.toMatchObject({
      direction: 'input',
      target: 'input',
      sample: { messages: [{ role: 'user', content: 'hello' }] },
      guardrails: { mode: 'enforce', rules: [] },
    });
  });

  it('reports unauthorized guardrail reads', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'gateway', 'guardrails', 'get'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json(
            { error: { code: 'UNAUTHORIZED', message: 'workspace session required' } },
            { status: 401 },
          ),
        ),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(3);
    expect(requests).toHaveLength(1);
  });

  it('requires a tool name when testing tool calls', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'gateway',
        'guardrails',
        'test',
        '--direction',
        'input',
        '--target',
        'tool_call',
        '--sample',
        '{"query":"x"}',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({})),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(6);
    expect(requests).toHaveLength(0);
  });
});
