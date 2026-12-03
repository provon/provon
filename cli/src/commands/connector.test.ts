import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

describe('provon connector commands', () => {
  it('lists project connectors', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'connectors', 'list'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ connectors: [{ kind: 'github', enabled: true }] }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/integrations');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { connectors: { connectors: [{ kind: 'github', enabled: true }] } },
    });
  });

  it('updates a connector from a config file', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-connector-config-'));
    try {
      const configPath = join(tempDir, 'github.json');
      await writeFile(
        configPath,
        JSON.stringify({ accountName: 'acme', defaultOwner: 'acme', defaultRepo: 'app' }),
      );

      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          '--project',
          'project_1',
          'connectors',
          'update',
          'github',
          '--config-file',
          configPath,
          '--secret',
          'ghp-token',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () => Response.json({ kind: 'github', enabled: true })),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('PUT');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/integrations/github');
      await expect(requests[0]!.json()).resolves.toEqual({
        config: { accountName: 'acme', defaultOwner: 'acme', defaultRepo: 'app' },
        secret: 'ghp-token',
      });
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { kind: 'github', enabled: true },
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('updates connector state without replacing its config', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'connectors',
        'update',
        'github',
        '--disabled',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ kind: 'github', enabled: false })),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('PATCH');
    await expect(requests[0]!.json()).resolves.toEqual({ enabled: false });
  });

  it('rotates a connector secret without changing config or enabled state', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'connectors',
        'update',
        'github',
        '--secret',
        'rotated-token',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ kind: 'github', enabled: false })),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('PUT');
    await expect(requests[0]!.json()).resolves.toEqual({ secret: 'rotated-token' });
  });

  it('deletes a connector', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'connectors', 'delete', 'github'],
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
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/integrations/github');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { kind: 'github', deleted: true },
    });
  });
});
