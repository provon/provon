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

describe('provon workspace commands', () => {
  describe('organizations', () => {
    it('lists organizations', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(['--api-key', 'sk_cli', 'workspace', 'organizations', 'list'], {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ organizations: [{ id: 'org-1', name: 'Acme' }] }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      });

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('GET');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/organizations');
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { organizations: { organizations: [{ id: 'org-1', name: 'Acme' }] } },
      });
    });

    it('creates an organization', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', 'workspace', 'organizations', 'create', 'Acme'],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () => Response.json({ id: 'org-1', name: 'Acme' })),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('POST');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/organizations');
      await expect(requests[0]!.json()).resolves.toEqual({ name: 'Acme' });
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { id: 'org-1', name: 'Acme' },
      });
    });

    it('gets an organization', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', 'workspace', 'organizations', 'get', 'org-1'],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () => Response.json({ id: 'org-1', name: 'Acme' })),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('GET');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/organizations/org-1');
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { id: 'org-1', name: 'Acme' },
      });
    });

    it('updates an organization', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          'workspace',
          'organizations',
          'update',
          'org-1',
          '--name',
          'Acme Inc',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () => Response.json({ id: 'org-1', name: 'Acme Inc' })),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('PATCH');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/organizations/org-1');
      await expect(requests[0]!.json()).resolves.toEqual({ name: 'Acme Inc' });
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { id: 'org-1', name: 'Acme Inc' },
      });
    });

    it('invites a user to an organization', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          'workspace',
          'organizations',
          'invite',
          'org-1',
          'alice@example.test',
          '--role',
          'ADMIN',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () => Response.json({ id: 'inv-1' })),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('POST');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/organizations/org-1/invitations');
      await expect(requests[0]!.json()).resolves.toEqual({
        email: 'alice@example.test',
        role: 'ADMIN',
      });
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { id: 'inv-1' },
      });
    });

    it('revokes an organization invitation', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          'workspace',
          'organizations',
          'revoke-invitation',
          'org-1',
          'inv-1',
        ],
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
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/organizations/org-1/invitations/inv-1');
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { revoked: true },
      });
    });

    it('sets a member role', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          'workspace',
          'organizations',
          'set-member-role',
          'org-1',
          'member-1',
          '--role',
          'ADMIN',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () => Response.json({ id: 'member-1', role: 'ADMIN' })),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('PATCH');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/organizations/org-1/members/member-1');
      await expect(requests[0]!.json()).resolves.toEqual({ role: 'ADMIN' });
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { id: 'member-1', role: 'ADMIN' },
      });
    });

    it('removes a member', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', 'workspace', 'organizations', 'remove-member', 'org-1', 'member-1'],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () => Response.json({ removed: true })),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('DELETE');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/organizations/org-1/members/member-1');
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { removed: true },
      });
    });
  });

  describe('projects', () => {
    it('lists projects', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(['--api-key', 'sk_cli', 'workspace', 'projects', 'list'], {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ projects: [{ id: 'proj-1', name: 'My Project' }] }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      });

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('GET');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects');
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { projects: { projects: [{ id: 'proj-1', name: 'My Project' }] } },
      });
    });

    it('creates a project', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          'workspace',
          'projects',
          'create',
          'My Project',
          '--organization-id',
          'org-1',
          '--description',
          'A test project',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () =>
            Response.json({ id: 'proj-1', name: 'My Project' }),
          ),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('POST');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects');
      await expect(requests[0]!.json()).resolves.toEqual({
        organizationId: 'org-1',
        name: 'My Project',
        description: 'A test project',
      });
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { id: 'proj-1', name: 'My Project' },
      });
    });

    it('gets a project', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(['--api-key', 'sk_cli', 'workspace', 'projects', 'get', 'proj-1'], {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ id: 'proj-1', name: 'My Project' })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      });

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('GET');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/proj-1');
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { id: 'proj-1', name: 'My Project' },
      });
    });

    it('updates a project', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          'workspace',
          'projects',
          'update',
          'proj-1',
          '--name',
          'Updated Project',
          '--slug',
          'updated-project',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () =>
            Response.json({ id: 'proj-1', name: 'Updated Project' }),
          ),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('PATCH');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/proj-1');
      await expect(requests[0]!.json()).resolves.toEqual({
        name: 'Updated Project',
        slug: 'updated-project',
      });
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { id: 'proj-1', name: 'Updated Project' },
      });
    });

    it('deletes a project', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', 'workspace', 'projects', 'delete', 'proj-1'],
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
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/proj-1');
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { projectId: 'proj-1', deleted: true },
      });
    });

    it('sets a project member role', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          'workspace',
          'projects',
          'set-member-role',
          'proj-1',
          'user-1',
          '--role',
          'ADMIN',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () =>
            Response.json({ projectId: 'proj-1', userId: 'user-1', role: 'ADMIN' }),
          ),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('PUT');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/proj-1/members/user-1');
      await expect(requests[0]!.json()).resolves.toEqual({ role: 'ADMIN' });
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { projectId: 'proj-1', userId: 'user-1', role: 'ADMIN' },
      });
    });

    it('removes a project member role override', async () => {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', 'workspace', 'projects', 'remove-member-role', 'proj-1', 'user-1'],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, () => Response.json({ removed: true })),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('DELETE');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/proj-1/members/user-1');
      expect(jsonOutput(chunks)).toMatchObject({
        ok: true,
        data: { removed: true },
      });
    });
  });
});
