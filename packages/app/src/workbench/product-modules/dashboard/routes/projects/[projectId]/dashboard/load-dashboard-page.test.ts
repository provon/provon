import { describe, expect, it } from 'vitest';
import type {
  ProjectDashboard,
  ProjectDashboardOverview,
} from '@provon/observability/dashboards/definition';
import type { ProjectSettings } from '@provon/api/workbench/api-types';
import { loadDashboardPage } from './load-dashboard-page';

const dashboard: ProjectDashboard = {
  id: 'dashdefault',
  name: 'Project Dashboard',
  description: '',
  definition: { widgets: [] },
  createdAt: 1,
  updatedAt: 1,
};
const overview: ProjectDashboardOverview = {
  dashboards: [
    {
      id: dashboard.id,
      name: dashboard.name,
      description: dashboard.description,
      widgetCount: 0,
      createdAt: dashboard.createdAt,
      updatedAt: dashboard.updatedAt,
      isDefault: true,
    },
  ],
  defaultDashboardId: dashboard.id,
  dashboard,
};

describe('dashboard page loader', () => {
  it.each([
    { role: 'OWNER', canUpdateProject: true, dashboardId: undefined },
    { role: 'VIEWER', canUpdateProject: false, dashboardId: undefined },
    { role: 'OWNER', canUpdateProject: true, dashboardId: 'dashdefault' },
    { role: 'VIEWER', canUpdateProject: false, dashboardId: 'dashdefault' },
  ] as const)(
    'uses API permissions for $role on dashboard $dashboardId',
    async ({ role, canUpdateProject, dashboardId }) => {
      const project: ProjectSettings = {
        id: 'pro123',
        organizationId: 'org123',
        slug: 'project-one',
        name: 'Project',
        description: '',
        role,
        members: [],
        capabilities: { canUpdateProject, canDeleteProject: false, canManageAccess: false },
      };
      const calls: string[] = [];
      const fetch = (async (request: RequestInfo | URL) => {
        const url = String(request);
        calls.push(url);
        if (url === '/v1/projects/pro123') return Response.json(project);
        if (url.startsWith('/v1/projects/pro123/dashboard-overview'))
          return Response.json(overview);
        throw new Error(`Unexpected request: ${url}`);
      }) as typeof globalThis.fetch;

      const data = await loadDashboardPage({
        fetch,
        projectId: 'pro123',
        projectSlug: 'project-one',
        dashboardId,
        url: new URL('https://app.example.test/projects/project-one/dashboard?range=7d'),
      });

      expect(data.dashboard.id).toBe(dashboard.id);
      expect(data.projectId).toBe('pro123');
      expect(data.projectSlug).toBe('project-one');
      expect(data.defaultDashboardId).toBe(dashboard.id);
      expect(data.range).toBe('7d');
      expect(data.canEdit).toBe(canUpdateProject);
      expect(calls).toEqual([
        `/v1/projects/pro123/dashboard-overview${dashboardId ? `?dashboardId=${dashboardId}` : ''}`,
        '/v1/projects/pro123',
      ]);
    },
  );

  it('rejects a missing project instead of returning incomplete page permissions', async () => {
    const fetch = (async (request: RequestInfo | URL) =>
      Response.json(
        String(request) === '/v1/projects/pro123' ? null : overview,
      )) as typeof globalThis.fetch;
    await expect(
      loadDashboardPage({
        fetch,
        projectId: 'pro123',
        projectSlug: 'project-one',
        url: new URL('https://app.example.test/projects/project-one/dashboard'),
      }),
    ).rejects.toMatchObject({ status: 404, body: { message: 'Project not found' } });
  });

  it('does not grant edits when the authoritative permission lookup fails', async () => {
    const fetch = (async (request: RequestInfo | URL) =>
      String(request) === '/v1/projects/pro123'
        ? Response.json({ error: { message: 'Forbidden' } }, { status: 403 })
        : Response.json(overview)) as typeof globalThis.fetch;
    await expect(
      loadDashboardPage({
        fetch,
        projectId: 'pro123',
        projectSlug: 'project-one',
        url: new URL('https://app.example.test/projects/project-one/dashboard'),
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
