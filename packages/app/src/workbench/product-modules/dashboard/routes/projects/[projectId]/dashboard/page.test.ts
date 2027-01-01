import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import DashboardPage from './page.svelte';
import DashboardDetailPage from './[dashboardId]/page.svelte';
import { loadDashboardPage } from './load-dashboard-page';
import type { WorkspaceProject } from '@provon/api/workbench/api-types';

vi.mock('$workbench/host', () => ({ workbenchHostCapabilities: { mcp: true } }));
vi.mock('$app/environment', () => ({ browser: false }));
vi.mock('$app/navigation', () => ({
  afterNavigate: vi.fn(),
  goto: vi.fn(),
  replaceState: vi.fn(),
}));
vi.mock('$lib/api/browser-client', () => ({ apiClient: {} }));
vi.mock('$lib/workspace/state', () => ({
  activeOrganization: {
    subscribe(run: (value: unknown) => void) {
      run(undefined);
      return () => {};
    },
  },
}));

describe('dashboard route permission rendering', () => {
  it.each([
    { page: DashboardPage, route: 'default', canEdit: true },
    { page: DashboardPage, route: 'default', canEdit: false },
    { page: DashboardDetailPage, route: 'detail', canEdit: true },
    { page: DashboardDetailPage, route: 'detail', canEdit: false },
  ])(
    'renders $route for canEdit=$canEdit with the real capability-free parent summary',
    async ({ page, canEdit }) => {
      const project: WorkspaceProject = {
        id: 'pro123',
        slug: 'project-one',
        organizationId: 'org123',
        name: 'Project',
        description: '',
        activatedAt: 1,
        role: 'OWNER',
      };
      const dashboard = {
        id: 'dashdefault',
        name: 'Project Dashboard',
        description: '',
        definition: { widgets: [] },
        createdAt: 1,
        updatedAt: 1,
      };
      const fetch = (async (request: RequestInfo | URL) => {
        if (String(request) === '/v1/projects/pro123') {
          return Response.json({
            ...project,
            members: [],
            capabilities: {
              canUpdateProject: canEdit,
              canDeleteProject: false,
              canManageAccess: false,
            },
          });
        }
        return Response.json({
          dashboard,
          dashboards: [{ ...dashboard, widgetCount: 0, isDefault: true }],
          defaultDashboardId: dashboard.id,
        });
      }) as typeof globalThis.fetch;
      const loaded = await loadDashboardPage({
        fetch,
        projectId: project.id,
        projectSlug: project.slug,
        url: new URL('https://app.example.test/projects/project-one/dashboard'),
      });
      const body = render(page, { props: { data: { project, ...loaded } } }).body;
      expect(body).toContain('Project Dashboard');
      expect(body).toContain('This dashboard is empty');
      expect(body.includes('aria-label="Add widget"')).toBe(canEdit);
    },
  );
});
