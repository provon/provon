import { describe, expect, it, vi } from 'vitest';
import { load } from './layout';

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
  it('provides project identity without fetching rules for the setup popover', async () => {
    const fetch = vi.fn(
      async () => new Response('not found', { status: 404 }),
    ) as unknown as typeof fetch;

    const data = await invokeLayoutLoad(fetch);

    expect(data.projectQuickstart).toEqual({
      projectId: 'project_1',
      activatedAt: 1_700_000_000_000,
      apiBaseUrl: 'https://app',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
