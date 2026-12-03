import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type { DashboardQueryService } from '@provon/observability/dashboards/query-service';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectDashboardStore } from '@provon/observability/dashboards/store';
import {
  DEFAULT_SEARCH_WIDGET,
  DEFAULT_DASHBOARD_WIDGETS,
} from '@provon/observability/dashboards/template';
import { isQueryWidget } from '@provon/observability/dashboards/definition';
import { createDashboardRoutes } from './routes.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const DEFAULT_PROJECT_API_PATH = `/v1/projects/${TEST_PROJECT_ID}`;

describe('createDashboardRoutes', () => {
  it('rejects retired presentation fields before entering the query service', async () => {
    const executeWidgetsWithPriorRange = vi.fn();
    const app = createRoutes({}, { executeWidgetsWithPriorRange });
    const chart = DEFAULT_DASHBOARD_WIDGETS.filter(isQueryWidget)[0]!;
    for (const config of [
      { query: chart.config.query, visual: { kind: 'summary' } },
      { query: chart.config.query, presentation: { kind: 'summary' } },
    ]) {
      const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/dashboard-queries`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ widgets: [{ ...chart, config }] }),
      });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'INVALID_DASHBOARD_DEFINITION' },
      });
    }
    expect(executeWidgetsWithPriorRange).not.toHaveBeenCalled();
  });

  it('completes search-only requests without invoking telemetry queries', async () => {
    const executeWidgetsWithPriorRange = vi.fn();
    const app = createRoutes({}, { executeWidgetsWithPriorRange });
    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/dashboard-queries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ widgets: [DEFAULT_SEARCH_WIDGET] }),
    });
    expect(response.status).toBe(200);
    const events = await response.text();
    expect(events).toContain('"totalWidgets":0');
    expect(events).toContain('event: complete');
    expect(executeWidgetsWithPriorRange).not.toHaveBeenCalled();
  });
  it('executes only query widgets in a mixed dashboard', async () => {
    const executeWidgetsWithPriorRange = vi.fn(async () => ({
      widgets: [],
      aborted: false,
      durationMs: 0,
    }));
    const app = createRoutes({}, { executeWidgetsWithPriorRange });
    const chart = DEFAULT_DASHBOARD_WIDGETS.filter(isQueryWidget)[0]!;
    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/dashboard-queries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ widgets: [DEFAULT_SEARCH_WIDGET, chart] }),
    });
    const events = await response.text();
    expect(events).toContain('"totalWidgets":1');
    expect(executeWidgetsWithPriorRange.mock.calls[0]?.[1]).toEqual([
      { id: chart.id, title: chart.title, query: chart.config.query },
    ]);
  });
  it('returns dashboard summaries and the selected dashboard in one overview response', async () => {
    const dashboard = {
      id: 'dashboard_2',
      name: 'Operations',
      description: '',
      definition: { widgets: [] },
      createdAt: 1,
      updatedAt: 1,
    };
    const overview = {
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
    const getProjectDashboardOverview = vi.fn(async () => overview);
    const app = createRoutes({ getProjectDashboardOverview });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/dashboard-overview?dashboardId=${dashboard.id}`,
    );

    expect(response.status).toBe(200);
    expect(getProjectDashboardOverview).toHaveBeenCalledWith(TEST_PROJECT_ID, dashboard.id);
    await expect(response.json()).resolves.toEqual(overview);
  });

  it('rejects dashboard query requests above the dashboard widget concurrency limit before execution', async () => {
    const app = createRoutes({});

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/dashboard-queries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ widgets: Array.from({ length: 25 }, () => ({})) }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'DASHBOARD_WIDGET_LIMIT_EXCEEDED' },
    });
  });

  it('updates the project default dashboard as an idempotent singleton resource', async () => {
    const setProjectDefaultDashboard = vi.fn(async () => ({
      dashboards: [],
      defaultDashboardId: 'dashboard_1',
    }));
    const app = createRoutes({ setProjectDefaultDashboard });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/default-dashboard`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dashboardId: 'dashboard_1' }),
    });

    expect(response.status).toBe(200);
    expect(setProjectDefaultDashboard).toHaveBeenCalledWith(TEST_PROJECT_ID, 'dashboard_1');
    await expect(response.json()).resolves.toEqual({
      dashboards: [],
      defaultDashboardId: 'dashboard_1',
    });
  });

  it('rejects an empty default dashboard id', async () => {
    const setProjectDefaultDashboard = vi.fn();
    const app = createRoutes({ setProjectDefaultDashboard });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/default-dashboard`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dashboardId: '  ' }),
    });

    expect(response.status).toBe(400);
    expect(setProjectDefaultDashboard).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_DASHBOARD_ID' },
    });
  });
});

function createRoutes(
  overrides: Partial<ProjectDashboardStore>,
  queryService: DashboardQueryService = {} as DashboardQueryService,
) {
  const store = {
    listProjectDashboards: vi.fn(),
    getProjectDashboardOverview: vi.fn(),
    createProjectDashboard: vi.fn(),
    getProjectDashboard: vi.fn(),
    updateProjectDashboard: vi.fn(),
    deleteProjectDashboard: vi.fn(),
    setProjectDefaultDashboard: vi.fn(),
    ...overrides,
  } as ProjectDashboardStore;

  return createDashboardRoutes({
    authResolver: new SingleTenantAuthResolver({
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
    }),
    store,
    queryService,
  });
}
