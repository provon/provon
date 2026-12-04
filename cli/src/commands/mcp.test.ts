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

const BASE = ['--api-key', 'sk_cli', '--project', 'project_1'];

async function runMcp(
  args: string[],
  respond: (req: Request) => Response = () => Response.json({}),
) {
  const requests: Request[] = [];
  const chunks: string[] = [];
  const errChunks: string[] = [];
  const code = await runCli([...BASE, ...args], {
    env: {},
    authStore: testAuthStore,
    fetch: recordRequests(requests, respond),
    stdout: (chunk) => chunks.push(chunk),
    stderr: (chunk) => errChunks.push(chunk),
  });
  return { code, requests, chunks, errChunks };
}

function pathOf(req: Request): string {
  return new URL(req.url).pathname;
}

describe('provon mcp commands', () => {
  // --- help smoke -----------------------------------------------------------
  it('prints help for the mcp group', async () => {
    const chunks: string[] = [];
    const code = await runCli([...BASE, 'mcp', '--help'], {
      env: {},
      authStore: testAuthStore,
      fetch: recordRequests([], () => Response.json({})),
      stdout: (chunk) => chunks.push(chunk),
      stderr: () => undefined,
    });
    expect(code).toBe(0);
    const help = chunks.join('');
    expect(help).toContain('servers');
    expect(help).toContain('policies');
    expect(help).toContain('tools');
    expect(help).toContain('openapi');
  });

  // --- servers --------------------------------------------------------------
  it('lists servers', async () => {
    const { code, requests, chunks } = await runMcp(['mcp', 'servers', 'list'], () =>
      Response.json({
        servers: [
          {
            id: 'mcp_srv_1',
            displayName: 'Upstream',
            connectionStatus: 'reachable',
            enabled: true,
          },
        ],
      }),
    );
    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/servers');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: {
        servers: [{ id: 'mcp_srv_1', displayName: 'Upstream', enabled: true }],
      },
    });
  });

  it('creates an http server with base URL', async () => {
    const { code, requests } = await runMcp(
      ['mcp', 'servers', 'create', 'My Upstream', '--url', 'https://upstream.example.com/mcp'],
      () => Response.json({ server: { id: 'mcp_srv_new' } }),
    );
    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('POST');
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/servers');
    await expect(requests[0]!.json()).resolves.toEqual({
      displayName: 'My Upstream',
      sourceKind: 'mcp',
      baseUrl: 'https://upstream.example.com/mcp',
      openapiSpec: null,
      enabled: true,
    });
  });

  it('rejects an http server without a URL', async () => {
    const { code, requests } = await runMcp(['mcp', 'servers', 'create', 'No URL']);
    expect(code).not.toBe(0);
    expect(requests).toHaveLength(0);
  });

  it('creates an openapi server from a spec file', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-mcp-spec-'));
    try {
      const specPath = join(tempDir, 'openapi.json');
      await writeFile(specPath, JSON.stringify({ openapi: '3.1.0', paths: {} }));
      const { code, requests } = await runMcp(
        ['mcp', 'servers', 'create', 'Petstore', '--source', 'openapi', '--spec-file', specPath],
        () => Response.json({ server: { id: 'mcp_srv_oas' } }),
      );
      expect(code).toBe(0);
      const body = await requests[0]!.json();
      expect(body).toMatchObject({
        displayName: 'Petstore',
        sourceKind: 'openapi',
        openapiSpec: { openapi: '3.1.0', paths: {} },
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('updates a server name and enabled state', async () => {
    const { code, requests } = await runMcp(
      ['mcp', 'servers', 'update', 'mcp_srv_1', '--name', 'Renamed', '--disabled'],
      () => Response.json({ server: { id: 'mcp_srv_1' } }),
    );
    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('PATCH');
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/servers/mcp_srv_1');
    await expect(requests[0]!.json()).resolves.toEqual({
      displayName: 'Renamed',
      enabled: false,
    });
  });

  it('deletes a server', async () => {
    const { code, requests, chunks } = await runMcp(
      ['mcp', 'servers', 'delete', 'mcp_srv_1'],
      () => new Response(null, { status: 204 }),
    );
    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('DELETE');
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/servers/mcp_srv_1');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { id: 'mcp_srv_1', deleted: true },
    });
  });

  it('tests upstream connectivity', async () => {
    const { code, requests } = await runMcp(['mcp', 'servers', 'test', 'mcp_srv_1'], () =>
      Response.json({ ok: true, connectionStatus: 'reachable', message: null, toolCount: 3 }),
    );
    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('POST');
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/servers/mcp_srv_1/test');
  });

  it('syncs the upstream catalog', async () => {
    const { code, requests } = await runMcp(['mcp', 'servers', 'sync', 'mcp_srv_1'], () =>
      Response.json({ catalogVersion: 2, tools: [], archivedTools: [] }),
    );
    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('POST');
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/servers/mcp_srv_1/sync');
  });

  // --- credentials ----------------------------------------------------------
  it('lists credentials', async () => {
    const { code, requests } = await runMcp(
      ['mcp', 'servers', 'credentials', 'list', 'mcp_srv_1'],
      () => Response.json({ credentials: [] }),
    );
    expect(code).toBe(0);
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/servers/mcp_srv_1/credentials');
  });

  it('adds a credential with a whitelisted auth method', async () => {
    const { code, requests } = await runMcp(
      [
        'mcp',
        'servers',
        'credentials',
        'add',
        'mcp_srv_1',
        '--label',
        'upstream-token',
        '--secret',
        'tok-123',
        '--auth-method',
        'x_api_key',
      ],
      () => Response.json({ credential: { id: 'mcp_cred_1' } }),
    );
    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('POST');
    await expect(requests[0]!.json()).resolves.toEqual({
      label: 'upstream-token',
      secret: 'tok-123',
      authMethod: 'x_api_key',
      enabled: true,
    });
  });

  it('deletes a credential', async () => {
    const { code, requests } = await runMcp(
      ['mcp', 'servers', 'credentials', 'delete', 'mcp_srv_1', 'mcp_cred_1'],
      () => new Response(null, { status: 204 }),
    );
    expect(code).toBe(0);
    expect(pathOf(requests[0]!)).toBe(
      '/v1/projects/project_1/mcp/servers/mcp_srv_1/credentials/mcp_cred_1',
    );
  });

  // --- openapi import -------------------------------------------------------
  it('imports an OpenAPI spec from a local file as raw text', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-mcp-oai-'));
    try {
      const specPath = join(tempDir, 'api.yaml');
      await writeFile(
        specPath,
        'openapi: "3.1.0"\ninfo:\n  title: Petstore\npaths:\n  /pets: {}\n',
      );
      const { code, requests } = await runMcp(
        ['mcp', 'openapi', 'import', '--spec-file', specPath],
        () =>
          Response.json({
            server: { id: 'mcp_srv_oai' },
            tools: [{ id: 'mcp_tool_1', normalizedToolName: 'list_pets' }],
          }),
      );
      expect(code).toBe(0);
      expect(requests[0]!.method).toBe('POST');
      expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/openapi/import');
      const body = await requests[0]!.json();
      expect(body).toMatchObject({ specText: expect.stringContaining('openapi: "3.1.0"') });
      expect(body.displayName).toBeUndefined();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('imports an OpenAPI spec from a URL with an explicit name', async () => {
    const { code, requests } = await runMcp(
      ['mcp', 'openapi', 'import', 'Petstore', '--url', 'https://example.test/openapi.json'],
      () =>
        Response.json({
          server: { id: 'mcp_srv_oai' },
          tools: [{ id: 'mcp_tool_1', normalizedToolName: 'list_pets' }],
        }),
    );
    expect(code).toBe(0);
    await expect(requests[0]!.json()).resolves.toEqual({
      displayName: 'Petstore',
      specUrl: 'https://example.test/openapi.json',
    });
  });

  it('requires exactly one import source', async () => {
    const { code, requests } = await runMcp(['mcp', 'openapi', 'import', 'Petstore']);
    expect(code).not.toBe(0);
    expect(requests).toHaveLength(0);
  });

  // --- tools ----------------------------------------------------------------
  it('lists tools for a server', async () => {
    const { code, requests, chunks } = await runMcp(['mcp', 'tools', 'list', 'mcp_srv_1'], () =>
      Response.json({
        tools: [{ id: 'mcp_tool_1', normalizedToolName: 'list_pets', publishState: 'published' }],
      }),
    );
    expect(code).toBe(0);
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/servers/mcp_srv_1/tools');
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { tools: [{ id: 'mcp_tool_1', publishState: 'published' }] },
    });
  });

  it('sets tool publish state', async () => {
    const { code, requests } = await runMcp(
      ['mcp', 'tools', 'set-publish-state', 'mcp_srv_1', 'mcp_tool_1', '--state', 'deprecated'],
      () => Response.json({ tool: { id: 'mcp_tool_1', publishState: 'deprecated' } }),
    );
    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('PATCH');
    expect(pathOf(requests[0]!)).toBe(
      '/v1/projects/project_1/mcp/servers/mcp_srv_1/tools/mcp_tool_1',
    );
    await expect(requests[0]!.json()).resolves.toEqual({ publishState: 'deprecated' });
  });

  // --- policies -------------------------------------------------------------
  it('lists policies', async () => {
    const { code, requests } = await runMcp(['mcp', 'policies', 'list'], () =>
      Response.json({ policies: [] }),
    );
    expect(code).toBe(0);
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/policies');
  });

  it('creates an allow policy scoped to servers and actions', async () => {
    const { code, requests } = await runMcp(
      [
        'mcp',
        'policies',
        'create',
        '--effect',
        'allow',
        '--principal-kind',
        'user',
        '--principal-ref',
        'usr_1',
        '--action',
        'read',
        '--action',
        'invoke',
        '--server',
        'mcp_srv_1',
        '--priority',
        '50',
      ],
      () => Response.json({ policy: { id: 'mcp_pol_1' } }),
    );
    expect(code).toBe(0);
    expect(requests[0]!.method).toBe('POST');
    await expect(requests[0]!.json()).resolves.toEqual({
      effect: 'allow',
      priority: 50,
      principalKind: 'user',
      principalRef: 'usr_1',
      serverIds: ['mcp_srv_1'],
      toolNames: null,
      actions: ['read', 'invoke'],
    });
  });

  it('creates a deny policy for an api_key principal with tool scope', async () => {
    const { code, requests } = await runMcp(
      [
        'mcp',
        'policies',
        'create',
        '--effect',
        'deny',
        '--principal-kind',
        'api_key',
        '--principal-ref',
        'key_1',
        '--action',
        'invoke',
        '--tool',
        'delete_pets',
      ],
      () => Response.json({ policy: { id: 'mcp_pol_2' } }),
    );
    expect(code).toBe(0);
    await expect(requests[0]!.json()).resolves.toEqual({
      effect: 'deny',
      priority: 100,
      principalKind: 'api_key',
      principalRef: 'key_1',
      serverIds: null,
      toolNames: ['delete_pets'],
      actions: ['invoke'],
    });
  });

  it('rejects a policy with no actions', async () => {
    const { code, requests } = await runMcp([
      'mcp',
      'policies',
      'create',
      '--effect',
      'allow',
      '--principal-kind',
      'user',
      '--principal-ref',
      'usr_1',
    ]);
    expect(code).not.toBe(0);
    expect(requests).toHaveLength(0);
  });

  it('deletes a policy', async () => {
    const { code, requests } = await runMcp(
      ['mcp', 'policies', 'delete', 'mcp_pol_1'],
      () => new Response(null, { status: 204 }),
    );
    expect(code).toBe(0);
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/policies/mcp_pol_1');
  });

  // --- gateway master switch ------------------------------------------------
  it('reads the MCP gateway settings', async () => {
    const { code, requests, chunks } = await runMcp(['mcp', 'settings', 'get'], () =>
      Response.json({ settings: { projectId: 'project_1', enabled: true } }),
    );
    expect(code).toBe(0);
    expect(pathOf(requests[0]!)).toBe('/v1/projects/project_1/mcp/settings');
    expect(jsonOutput(chunks)).toMatchObject({ data: { settings: { enabled: true } } });
  });

  it('pauses and resumes the MCP gateway', async () => {
    const paused = await runMcp(['mcp', 'settings', 'pause'], () =>
      Response.json({ settings: { projectId: 'project_1', enabled: false } }),
    );
    expect(paused.code).toBe(0);
    expect(pathOf(paused.requests[0]!)).toBe('/v1/projects/project_1/mcp/pause');

    const resumed = await runMcp(['mcp', 'settings', 'resume'], () =>
      Response.json({ settings: { projectId: 'project_1', enabled: true } }),
    );
    expect(resumed.code).toBe(0);
    expect(pathOf(resumed.requests[0]!)).toBe('/v1/projects/project_1/mcp/resume');
  });

  it('reads a credential secret from stdin', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        ...BASE,
        'mcp',
        'servers',
        'credentials',
        'add',
        'mcp_srv_1',
        '--label',
        'rotated',
        '--secret-stdin',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ credential: { id: 'mcp_cred_1', label: 'rotated' } }),
        ),
        readStdin: async () => new TextEncoder().encode('stdin-secret\n'),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );
    expect(code).toBe(0);
    await expect(requests[0]!.json()).resolves.toMatchObject({ secret: 'stdin-secret' });
  });

  // --- human output ---------------------------------------------------------
  it('renders human output for servers list', async () => {
    const { code, chunks } = await runMcp(['mcp', '--output', 'human', 'servers', 'list'], () =>
      Response.json({
        servers: [
          {
            id: 'mcp_srv_1',
            displayName: 'Upstream',
            connectionStatus: 'reachable',
            enabled: true,
          },
        ],
      }),
    );
    expect(code).toBe(0);
    const out = chunks.join('');
    expect(out).toContain('mcp_srv_1');
    expect(out).toContain('Upstream');
    expect(out).not.toContain('"ok"');
  });
});
