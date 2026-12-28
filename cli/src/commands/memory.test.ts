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

function jsonOutput<T>(chunks: string[]): T {
  const parsed: unknown = JSON.parse(chunks.join(''));
  return parsed as T;
}

const reconciliation = {
  projectId: 'project_1',
  applied: false,
  status: 'completed',
  operations: [{ op: 'archive', memoryId: 'mmem_1', reason: 'duplicate', duplicateOf: 'mmem_2' }],
  rejected: [],
  created: 0,
  updated: 0,
  archived: 0,
  skipped: [],
};

describe('provon memory commands', () => {
  it('exposes memory reconcile in help', async () => {
    const chunks: string[] = [];
    const code = await runCli(['memory', '--help'], {
      stdout: (chunk) => chunks.push(chunk),
      stderr: () => undefined,
    });
    expect(code).toBe(0);
    expect(chunks.join('')).toContain('reconcile');
  });

  it('defaults to a dry-run request', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'memory', 'reconcile'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ reconciliation })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('POST');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/memories/reconcile');
    expect(JSON.parse(await requests[0]!.text())).toEqual({});
    expect(jsonOutput<{ data: unknown }>(chunks).data).toEqual(reconciliation);
  });

  it('passes --apply and --since through to the API', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'memory',
        'reconcile',
        '--apply',
        '--since',
        '1700000000000',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ reconciliation: { ...reconciliation, applied: true } }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(JSON.parse(await requests[0]!.text())).toEqual({
      apply: true,
      sinceMs: 1700000000000,
    });
    expect(jsonOutput<{ data: { applied: boolean } }>(chunks).data.applied).toBe(true);
  });
});
