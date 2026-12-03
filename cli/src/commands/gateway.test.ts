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
        '--api-key',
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
    await expect(requests[0]!.json()).resolves.toMatchObject({
      provider: 'internal-kimi',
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
        '--api-key',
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
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/gateway/providers/test-connection',
    );
    await expect(requests[0]!.json()).resolves.toMatchObject({
      provider: 'internal-kimi',
      endpointConfig: {
        mode: 'exact-url',
        endpointUrls: { 'chat-completions': 'https://models.example/custom/chat' },
      },
      model: 'kimi-2.7-code',
    });
  });
});
