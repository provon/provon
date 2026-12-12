import { afterEach, describe, expect, it, vi } from 'vitest';
import { load } from './page';

const host = vi.hoisted(() => ({ mcp: true }));
vi.mock('$workbench/host', () => ({ workbenchHostCapabilities: host }));

afterEach(() => {
  host.mcp = true;
});

/**
 * The project page loads servers, the catalog, and gateway settings. Access
 * rules are loaded too: they drive the list's allow-rule coverage and
 * attention filter, while rule authoring stays on each server detail page.
 */
const fixtures = {
  servers: { servers: [{ id: 'mcp_srv_1', displayName: 'Upstream' }] },
  tools: {
    catalogVersion: 3,
    tools: [
      {
        id: 'hosted:now',
        origin: 'hosted',
        serverId: null,
        normalizedToolName: 'now',
        title: 'Now',
        description: '',
        publishState: 'published',
        connection: null,
        availability: { state: 'available' },
      },
    ],
  },
  settings: {
    settings: { projectId: 'project_1', enabled: true, createdAt: 1, updatedAt: 1 },
  },
  policies: {
    policies: [
      {
        id: 'mcpl_1',
        projectId: 'project_1',
        effect: 'allow',
        priority: 100,
        principal: { kind: 'api_key', ref: 'key_1' },
        serverIds: null,
        toolNames: null,
        actions: ['read', 'invoke'],
        createdBy: null,
      },
    ],
  },
};

function jsonFetch(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
}

const parentData = {
  projectId: 'project_1',
  projectSlug: 'acme',
  project: { id: 'project_1', name: 'Acme', role: 'OWNER' },
};

describe('MCP project page load', () => {
  it('loads MCP connections and the tool catalog', async () => {
    const calls: string[] = [];
    const fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/mcp/servers')) return jsonFetch(fixtures.servers)(input);
      if (url.endsWith('/mcp/tools')) return jsonFetch(fixtures.tools)(input);
      if (url.endsWith('/mcp/settings')) return jsonFetch(fixtures.settings)(input);
      if (url.endsWith('/mcp/policies')) return jsonFetch(fixtures.policies)(input);
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const data = await load({
      fetch,
      parent: async () => parentData,
      params: {},
      url: new URL('https://app/projects/acme/mcp'),
      route: { id: '/mcp', optional: [] },
      depends: () => {},
      parentRouteIds: [],
    } as Parameters<typeof load>[0]);

    expect(data.projectSlug).toBe('acme');
    expect(data.servers).toHaveLength(1);
    expect(data.tools).toHaveLength(1);
    expect(data.tools[0]?.normalizedToolName).toBe('now');
    expect(data.gatewaySettings.enabled).toBe(true);
    expect(data.policies.error).toBeNull();
    expect(data.policies.items).toHaveLength(1);
    expect(calls).toContain('/v1/projects/project_1/mcp/tools');
    expect(calls).toContain('/v1/projects/project_1/mcp/settings');
    expect(calls).toContain('/v1/projects/project_1/mcp/policies');
  });

  it('returns 404 without loading data when the host hides MCP', async () => {
    host.mcp = false;
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }));

    await expect(
      load({
        fetch,
        parent: async () => parentData,
        params: {},
        url: new URL('https://app/projects/acme/mcp'),
        route: { id: '/mcp', optional: [] },
        depends: () => {},
        parentRouteIds: [],
      } as Parameters<typeof load>[0]),
    ).rejects.toMatchObject({ status: 404 });
    expect(fetch).not.toHaveBeenCalled();
  });
});
