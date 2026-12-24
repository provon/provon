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

const rulesDocument = {
  guardrails: {
    settings: { mode: 'enforce' },
    rules: [{ id: 'provon.guard.word-list', enabled: false, config: { action: 'block' } }],
  },
  diagnosis: { rules: [] },
  memory: { rules: [] },
};

describe('project layout quickstart data', () => {
  it('loads the guardrail rules for the quickstart baseline-rules card', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/projects/project_1/rules')) return jsonResponse(rulesDocument);
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const data = await invokeLayoutLoad(fetch);

    expect(data.projectQuickstart.initialGuardrails).toEqual(rulesDocument.guardrails);
    expect(data.projectQuickstart.rulesLoadError).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the shell usable when the rules request fails', async () => {
    const fetch = vi.fn(async () =>
      jsonResponse({ error: 'boom' }, 500),
    ) as unknown as typeof fetch;

    const data = await invokeLayoutLoad(fetch);

    expect(data.projectQuickstart.initialGuardrails).toBeNull();
    expect(data.projectQuickstart.rulesLoadError).toContain('Could not load');
  });
});
