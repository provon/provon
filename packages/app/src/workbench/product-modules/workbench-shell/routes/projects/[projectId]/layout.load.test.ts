import { describe, expect, it, vi } from 'vitest';
import { load } from './layout';

const parentData = {
  session: { user: { id: 'user_1' } },
  workspace: {
    projects: [{ id: 'project_1', slug: 'acme', name: 'Acme', activatedAt: 1_700_000_000_000 }],
    organizations: [],
  },
};

function invokeLayoutLoad(fetch: typeof fetch, depends: (resource: string) => void = () => {}) {
  return load({
    fetch,
    parent: async () => parentData,
    params: { projectId: 'acme' },
    url: new URL('https://app/projects/acme/dashboard'),
    route: { id: '/projects/[projectId]', optional: [] },
    depends,
    parentRouteIds: [],
  } as Parameters<typeof load>[0]);
}

describe('project layout task list data', () => {
  it('loads project tasks for the sidebar alongside project identity', async () => {
    const tasks = [{ id: 'attk_1', prompt: 'Ship it', stage: 'working' }];
    const fetchMock = vi.fn(async () => Response.json({ tasks, next_cursor: 'cursor-page-2' }));
    const depends = vi.fn();

    const data = await invokeLayoutLoad(fetchMock as unknown as typeof fetch, depends);

    expect(data.projectQuickstart).toEqual({
      projectId: 'project_1',
      activatedAt: 1_700_000_000_000,
      apiBaseUrl: 'https://app',
    });
    expect(data.tasks).toEqual(tasks);
    expect(data.tasksNextCursor).toBe('cursor-page-2');
    expect(data.tasksError).toBeNull();
    expect(depends).toHaveBeenCalledWith('provon:tasks');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]), 'https://app.example.test');
    expect(requestUrl.pathname).toBe('/v1/projects/project_1/tasks');
    expect(requestUrl.searchParams.get('limit')).toBe('50');
  });

  it('keeps the project layout usable when the task list fails to load', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Task list unavailable' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const data = await invokeLayoutLoad(fetchMock as unknown as typeof fetch);

    expect(data.tasks).toEqual([]);
    expect(data.tasksNextCursor).toBeNull();
    expect(data.tasksError).toBe('Task list unavailable');
  });
});
