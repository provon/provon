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

describe('provon finding commands', () => {
  it('exposes only the approved finding commands', async () => {
    const chunks: string[] = [];
    const code = await runCli(['findings', '--help'], {
      stdout: (chunk) => chunks.push(chunk),
      stderr: () => undefined,
    });

    const help = chunks.join('');
    expect(code).toBe(0);
    expect(help).toContain('  list');
    expect(help).toContain('  get');
    expect(help).toContain('  update');
    expect(help).toContain('  handoff');
    expect(help).toContain('  handoffs');
    expect(help).toContain('  work-items');
    expect(help).toContain('  discover');
    expect(help).toContain('  analyze');
    expect(help).toContain('  rules');
    expect(help).not.toContain('  settings');
    expect(help).not.toContain('  delete');
  });

  it('queries a diagnostic run with the revision returned by submission', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'findings',
        'run',
        'conv/1',
        '--revision',
        'revision-1',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ status: 'pending', outcome: null })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );
    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/diagnostics/analysis-runs/conv%2F1',
    );
    expect(new URL(requests[0]!.url).searchParams.get('revision')).toBe('revision-1');
    expect(jsonOutput(chunks)).toMatchObject({ data: { status: 'pending', outcome: null } });
  });

  it('lists project findings with supported filters', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'findings',
        'list',
        '--review-status',
        'confirmed',
        '--resolution-status',
        'unresolved',
        '--severity',
        'critical,high',
        '--stage',
        'runtime',
        '--tracker',
        'github',
        '--queue',
        'active',
        '--search',
        'refund',
        '--min-score',
        '0.75',
        '--min-confidence',
        '0.5',
        '--last-seen-after',
        '1000',
        '--last-seen-before',
        '2000',
        '--cursor',
        'cursor-1',
        '--limit',
        '25',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ findings: [{ id: 'fnd_1', reviewStatus: 'confirmed' }] }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe('/v1/projects/project_1/diagnostics/findings');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      reviewStatus: 'confirmed',
      resolutionStatus: 'unresolved',
      severity: 'critical,high',
      stage: 'runtime',
      tracker: 'github',
      queue: 'active',
      search: 'refund',
      minDiagnosticScore: '0.75',
      minConfidence: '0.5',
      lastSeenAfter: '1000',
      lastSeenBefore: '2000',
      cursor: 'cursor-1',
      limit: '25',
    });
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { findings: [{ id: 'fnd_1', reviewStatus: 'confirmed' }] },
    });
  });

  it('gets and updates a finding', async () => {
    const requests: Request[] = [];
    const getChunks: string[] = [];
    const fetchImpl = recordRequests(requests, (request) =>
      Response.json({
        id: 'fnd/1',
        reviewStatus: request.method === 'PATCH' ? 'confirmed' : 'unreviewed',
        resolutionStatus: request.method === 'PATCH' ? 'resolved' : 'unresolved',
      }),
    );

    const getCode = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'findings', 'get', 'fnd/1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: fetchImpl,
        stdout: (chunk) => getChunks.push(chunk),
        stderr: () => undefined,
      },
    );
    const updateChunks: string[] = [];
    const updateCode = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'findings',
        'update',
        'fnd/1',
        '--review-status',
        'confirmed',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: fetchImpl,
        stdout: (chunk) => updateChunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(getCode).toBe(0);
    expect(updateCode).toBe(0);
    expect(requests.map((request) => [request.method, new URL(request.url).pathname])).toEqual([
      ['GET', '/v1/projects/project_1/diagnostics/findings/fnd%2F1'],
      ['PATCH', '/v1/projects/project_1/diagnostics/findings/fnd%2F1'],
    ]);
    await expect(requests[1]!.json()).resolves.toEqual({
      reviewStatus: 'confirmed',
    });
    expect(jsonOutput(getChunks)).toMatchObject({
      data: { id: 'fnd/1', reviewStatus: 'unreviewed' },
    });
    expect(jsonOutput(updateChunks)).toMatchObject({
      data: { id: 'fnd/1', reviewStatus: 'confirmed', resolutionStatus: 'resolved' },
    });
  });

  it('requires and forwards a structured dismissal reason', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'findings',
        'update',
        'fnd_1',
        '--review-status',
        'dismissed',
        '--dismissal-reason',
        'false_positive',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ id: 'fnd_1' })),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    await expect(requests[0]!.json()).resolves.toEqual({
      reviewStatus: 'dismissed',
      dismissalReason: 'false_positive',
    });
  });

  it('rejects changing review and resolution in the same command', async () => {
    const requests: Request[] = [];
    const errors: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'findings',
        'update',
        'fnd_1',
        '--review-status',
        'confirmed',
        '--resolution-status',
        'resolved',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({})),
        stdout: () => undefined,
        stderr: (chunk) => errors.push(chunk),
      },
    );

    expect(code).toBe(6);
    expect(requests).toEqual([]);
    expect(jsonOutput(errors)).toMatchObject({
      error: { code: 'findings.conflicting_update' },
    });
  });

  it('rejects an update without a supported field', async () => {
    const requests: Request[] = [];
    const errors: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'findings', 'update', 'fnd_1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({})),
        stdout: () => undefined,
        stderr: (chunk) => errors.push(chunk),
      },
    );

    expect(code).toBe(6);
    expect(requests).toEqual([]);
    expect(jsonOutput(errors)).toMatchObject({
      ok: false,
      error: { code: 'findings.empty_update' },
    });
  });

  it('hands a finding off with provider destination fields', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'findings',
        'handoff',
        'fnd_1',
        '--provider',
        'github',
        '--destination',
        'owner=provon',
        '--destination',
        'repo=platform',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ id: 'fnd_1', reviewStatus: 'confirmed' }, { status: 201 }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('POST');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/diagnostics/findings/fnd_1/handoffs',
    );
    await expect(requests[0]!.json()).resolves.toEqual({
      provider: 'github',
      destination: { owner: 'provon', repo: 'platform' },
    });
    expect(jsonOutput(chunks)).toMatchObject({
      data: { id: 'fnd_1', reviewStatus: 'confirmed' },
    });
  });

  it('retries and abandons handoffs by handoff id', async () => {
    const requests: Request[] = [];
    const fetchImpl = recordRequests(requests, () => Response.json({ id: 'fnd_1' }));
    for (const action of ['retry', 'abandon']) {
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          '--project',
          'project_1',
          'findings',
          'handoffs',
          action,
          'fnd_1',
          'fh_1',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: fetchImpl,
          stdout: () => undefined,
          stderr: () => undefined,
        },
      );
      expect(code).toBe(0);
    }

    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      '/v1/projects/project_1/diagnostics/findings/fnd_1/handoffs/fh_1/retry',
      '/v1/projects/project_1/diagnostics/findings/fnd_1/handoffs/fh_1/abandon',
    ]);
  });

  it('fetches a diagnostic rule by id', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'findings', 'rules', 'get', 'rule-1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ id: 'rule-1', key: 'runtime-reliability' }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/diagnostics/rules/rule-1',
    );
    expect(jsonOutput(chunks)).toMatchObject({
      data: { id: 'rule-1', key: 'runtime-reliability' },
    });
  });

  it('enables a diagnostic rule through the unified Rules API', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'findings', 'rules', 'enable', 'rule-1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ revision: 2, rule: { id: 'rule-1', status: 'enabled' } }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('PATCH');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/rules/rule-1');
    await expect(requests[0]!.json()).resolves.toEqual({ status: 'enabled' });
    expect(jsonOutput<{ data: { id: string; status: string } }>(chunks)).toMatchObject({
      data: { id: 'rule-1', status: 'enabled' },
    });
  });

  it('disables a diagnostic rule through the unified Rules API', async () => {
    const requests: Request[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'findings', 'rules', 'disable', 'rule-1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ revision: 2, rule: { id: 'rule-1', status: 'disabled' } }),
        ),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('PATCH');
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/rules/rule-1');
    await expect(requests[0]!.json()).resolves.toEqual({ status: 'disabled' });
  });

  it('configures a diagnostic rule through the unified Rules API', async () => {
    const requests: Request[] = [];
    const configuration = { minDiagnosticConfidence: 0.8 };
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'findings',
        'rules',
        'configure',
        'rule-1',
        JSON.stringify(configuration),
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ revision: 3, rule: { id: 'rule-1', configuration } }),
        ),
        stdout: () => undefined,
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/rules/rule-1');
    await expect(requests[0]!.json()).resolves.toEqual({ configuration });
  });

  it('lists work items for a finding', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'findings', 'work-items', 'list', 'fnd_1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ workItems: [{ id: 'fwi-1' }] })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/diagnostics/findings/fnd_1/work-items',
    );
    expect(jsonOutput(chunks)).toMatchObject({
      data: { workItems: [{ id: 'fwi-1' }] },
    });
  });

  it('fetches a single finding work item', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'findings',
        'work-items',
        'get',
        'fnd_1',
        'fwi_1',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ workItem: { id: 'fwi_1' } })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/diagnostics/findings/fnd_1/work-items/fwi_1',
    );
    expect(jsonOutput(chunks)).toMatchObject({
      data: { workItem: { id: 'fwi_1' } },
    });
  });
});
