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

describe('provon api-key commands', () => {
  it('lists project API keys', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'api-keys', 'list'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ keys: [{ id: 'key-1' }] })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/api-keys');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { keys: [{ id: 'key-1' }] },
    });
  });

  it('creates a project API key', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'api-keys',
        'create',
        '--name',
        'CI key',
        '--capabilities',
        'telemetry:read,guides:read',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ key: { id: 'key-1', name: 'CI key' } }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('POST');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/api-keys');
    await expect(requests[0]!.json()).resolves.toEqual({
      scope: 'org',
      name: 'CI key',
      capabilities: ['telemetry:read', 'guides:read'],
    });
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { key: { id: 'key-1', name: 'CI key' } },
    });
  });

  it('renames an API key', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'api-keys',
        'rename',
        'key-1',
        '--name',
        'Updated key',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ key: { id: 'key-1', name: 'Updated key' } }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('PATCH');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/api-keys/key-1');
    await expect(requests[0]!.json()).resolves.toEqual({ name: 'Updated key' });
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { key: { id: 'key-1', name: 'Updated key' } },
    });
  });

  it('revokes a project API key', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'api-keys', 'revoke', 'key-1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ revoked: true })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('DELETE');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/api-keys/key-1');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { keyId: 'key-1', revoked: true },
    });
  });

  it('creates a usage policy for an API key', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'api-keys',
        'usage-policies',
        'create',
        'key-1',
        '--metric',
        'requests',
        '--mode',
        'rate_limit',
        '--limit',
        '100',
        '--window',
        'hour',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ policy: { id: 'policy-1', keyId: 'key-1' } }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('POST');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/api-keys/key-1/usage-policies',
    );
    await expect(requests[0]!.json()).resolves.toEqual({
      metric: 'requests',
      mode: 'rate_limit',
      limitValue: 100,
      windowPolicy: 'hour',
      enabled: true,
    });
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { policy: { id: 'policy-1', keyId: 'key-1' } },
    });
  });

  it('updates a usage policy', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'api-keys',
        'usage-policies',
        'update',
        'key-1',
        'policy-1',
        '--limit',
        '200',
        '--enabled',
        'false',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ policy: { id: 'policy-1', enabled: false } }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('PATCH');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/api-keys/key-1/usage-policies/policy-1',
    );
    await expect(requests[0]!.json()).resolves.toEqual({
      limitValue: 200,
      enabled: false,
    });
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { policy: { id: 'policy-1', enabled: false } },
    });
  });

  it('deletes a usage policy', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'api-keys',
        'usage-policies',
        'delete',
        'key-1',
        'policy-1',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ deleted: true })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('DELETE');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/api-keys/key-1/usage-policies/policy-1',
    );
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { keyId: 'key-1', policyId: 'policy-1', deleted: true },
    });
  });
});
