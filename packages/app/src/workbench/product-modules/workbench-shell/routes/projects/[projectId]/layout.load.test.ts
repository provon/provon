import { describe, expect, it, vi } from 'vitest';
import { load } from './layout';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const parentData = {
  session: { user: { id: 'user_1' } },
  workspace: {
    projects: [{ id: 'project_1', slug: 'acme', name: 'Acme', activatedAt: 1_700_000_000_000 }],
    organizations: [],
  },
};

function invokeLayoutLoad(fetch: typeof fetch) {
  return load({
    fetch,
    parent: async () => parentData,
    params: { projectId: 'acme' },
    url: new URL('https://app/projects/acme/dashboard'),
    route: { id: '/projects/[projectId]', optional: [] },
    depends: () => {},
    parentRouteIds: [],
  } as Parameters<typeof load>[0]);
}

describe('project layout quickstart data', () => {
  it('loads the guardrail profile for the quickstart first-rule card', async () => {
    const profile = { schema: 'provon.guardrails/v1', mode: 'enforce', rules: [] };
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/projects/project_1/gateway/guardrails')) return jsonResponse(profile);
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const data = await invokeLayoutLoad(fetch);

    expect(data.projectQuickstart.initialGuardrailProfile).toEqual(profile);
    expect(data.projectQuickstart.guardrailLoadError).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the shell usable when the profile request fails', async () => {
    const fetch = vi.fn(async () =>
      jsonResponse({ error: 'boom' }, 500),
    ) as unknown as typeof fetch;

    const data = await invokeLayoutLoad(fetch);

    expect(data.projectQuickstart.initialGuardrailProfile).toBeNull();
    expect(data.projectQuickstart.guardrailLoadError).toContain('Could not load');
  });
});
