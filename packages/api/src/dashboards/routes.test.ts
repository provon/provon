import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type { DashboardQueryService } from '@provon/observability/dashboards/query-service';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectDashboardStore } from '@provon/observability/dashboards/store';
import { DEFAULT_DASHBOARD_WIDGETS } from '@provon/observability/dashboards/template';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
import { createDashboardRoutes } from './routes.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const DEFAULT_PROJECT_API_PATH = `/v1/projects/${TEST_PROJECT_ID}`;
const chart: QueryWidgetDefinition = {
  kind: 'query',
  id: 'sessions',
  title: 'Sessions',
  layout: { columnSpan: 4, rowSpan: 1 },
  config: {
    query: { view: 'spans', shape: 'single', metric: 'total_conversations' },
    presentation: { display: 'metric' },
  },
};

describe('createDashboardRoutes', () => {
  it('rejects retired presentation fields before entering the query service', async () => {
    const executeWidgetsWithPriorRange = vi.fn();
    const app = createRoutes({}, { executeWidgetsWithPriorRange });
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

  it('completes empty requests without invoking telemetry queries', async () => {
    const executeWidgetsWithPriorRange = vi.fn();
    const app = createRoutes({}, { executeWidgetsWithPriorRange });
    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/dashboard-queries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ widgets: [] }),
    });
    expect(response.status).toBe(200);
    const events = await response.text();
    expect(events).toContain('"totalWidgets":0');
    expect(events).toContain('event: complete');
    expect(executeWidgetsWithPriorRange).not.toHaveBeenCalled();
  });
  it('streams one result per chart with grouped totals or multiple metrics', async () => {
    const executeWidgetsWithPriorRange = vi.fn<
      DashboardQueryService['executeWidgetsWithPriorRange']
    >(async (_projectId, widgets, _start, _end, options) => {
      const results = widgets.map((widget, index) => ({
        widget,
        index,
        status: 'success' as const,
        durationMs: 1,
        result: { rows: [{ metric_value: index + 1 }] },
      }));
      for (const result of [...results].reverse()) await options?.onWidgetResult?.(result);
      return { widgets: results, aborted: false, durationMs: 1 };
    });
    const app = createRoutes({}, { executeWidgetsWithPriorRange });
    const start = Date.UTC(2027, 0, 1);
    const end = Date.UTC(2027, 0, 8);
    const usageWidgets = structuredClone(DEFAULT_DASHBOARD_WIDGETS);
    const filters = [{ column: 'environment', operator: 'eq', value: 'prod' }] as const;
    for (const widget of usageWidgets) widget.config.query.filters = [...filters];
    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/dashboard-queries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        range: `${start}-${end}`,
        widgets: [...usageWidgets, chart],
      }),
    });
    const events = await response.text();
    expect(events).toContain('"totalWidgets":3');
    expect(executeWidgetsWithPriorRange).toHaveBeenCalledOnce();
    const [projectId, units, queryStart, queryEnd] = executeWidgetsWithPriorRange.mock.calls[0]!;
    expect([projectId, queryStart, queryEnd]).toEqual([TEST_PROJECT_ID, start, end]);
    expect(units.map((unit) => unit.query)).toMatchObject([
      { metric: 'total_cost', dimensions: ['service'], timeBucket: 'day', timeBasis: 'span_start' },
      { metric: 'total_cost', timeBucket: 'day', timeBasis: 'span_start' },
      { metric: 'model_input_tokens', timeBucket: 'hour', timeBasis: 'span_start' },
      { metric: 'model_output_tokens', timeBucket: 'hour', timeBasis: 'span_start' },
      chart.config.query,
    ]);
    expect(units[1]?.query.dimensions).toBeUndefined();
    expect(units.slice(0, 4).map((unit) => unit.query.filters)).toEqual(Array(4).fill(filters));
    const data = events
      .split('\n\n')
      .filter((event) => event.startsWith('event: widget_data\n'))
      .map((event) => JSON.parse(event.split('\ndata: ')[1]!));
    expect(data).toMatchObject([
      { widgetId: 'sessions', rows: [{ metric_value: 5 }] },
      {
        widgetId: 'hourly-usage',
        timeBucket: 'hour',
        rows: [
          { metric_key: 'model_input_tokens', metric_value: 3 },
          { metric_key: 'model_output_tokens', metric_value: 4 },
        ],
      },
      {
        widgetId: 'agent-spend',
        timeBucket: 'day',
        rows: [{ metric_value: 1 }],
        secondaryRows: [{ metric_value: 2 }],
      },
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
