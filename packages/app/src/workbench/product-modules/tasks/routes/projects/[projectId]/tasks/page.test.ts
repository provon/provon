import { describe, expect, it, vi } from 'vitest';
import { AGENT_TASK_STATUS_GROUPS } from '@provon/tasks/tasks';
import { load } from './page';

function fetchStub() {
  return vi.fn(async (request: RequestInfo | URL) => {
    const url = new URL(String(request), 'https://app.example.test');
    if (url.pathname.endsWith('/runners')) return Response.json({ runners: [] });
    return Response.json({ tasks: [] });
  });
}

function requestUrls(fetchMock: ReturnType<typeof fetchStub>): URL[] {
  return fetchMock.mock.calls.map(
    ([request]) => new URL(String(request), 'https://app.example.test'),
  );
}

function listRequest(fetchMock: ReturnType<typeof fetchStub>): URL | undefined {
  return requestUrls(fetchMock).find((url) => url.pathname.endsWith('/tasks'));
}

describe('tasks page loader', () => {
  it('accepts every status group as a filter and forwards it to the list request', async () => {
    for (const status of AGENT_TASK_STATUS_GROUPS) {
      const fetchMock = fetchStub();
      const result = await load({
        fetch: fetchMock as unknown as typeof globalThis.fetch,
        parent: async () => ({ projectId: 'project_1', projectSlug: 'project-1' }),
        url: new URL(`https://app.example.test/projects/project-1/tasks?status=${status}`),
      } as never);

      expect(result.status).toBe(status);
      expect(listRequest(fetchMock)?.searchParams.get('status')).toBe(status);
    }
  });

  it('ignores an unknown status filter and loads every task', async () => {
    const fetchMock = fetchStub();
    const result = await load({
      fetch: fetchMock as unknown as typeof globalThis.fetch,
      parent: async () => ({ projectId: 'project_1', projectSlug: 'project-1' }),
      url: new URL('https://app.example.test/projects/project-1/tasks?status=working'),
    } as never);

    expect(result.status).toBe('');
    expect(listRequest(fetchMock)?.searchParams.has('status')).toBe(false);
  });
});
