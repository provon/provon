import { describe, expect, it, vi } from 'vitest';
import type {
  DashboardQueryExecutionResult,
  DashboardQueryWidgetDefinition,
  DashboardWidgetQueryExecution,
} from '@provon/observability/dashboards/query-service';
import { ViewRoutingDashboardQueryService } from './view-routing-query-service.js';

function fakeService(
  handler: (widgets: DashboardQueryWidgetDefinition[]) => Record<string, unknown>[],
) {
  return {
    maxConcurrentWidgets: 1,
    executeWidgetsWithPriorRange: vi.fn(
      async (
        _projectId: string,
        widgets: DashboardQueryWidgetDefinition[],
        _startMs: number,
        _endMs: number,
        options: Parameters<
          NonNullable<
            (typeof import('@provon/observability/dashboards/query-service').DashboardQueryService)['executeWidgetsWithPriorRange']
          >
        >[3] = {},
      ): Promise<DashboardQueryExecutionResult> => {
        const widgetsOut: DashboardWidgetQueryExecution[] = widgets.map((widget, index) => ({
          status: 'success',
          index,
          widget,
          result: { rows: handler(widgets), trend: null },
          durationMs: 1,
        }));
        for (const execution of widgetsOut) {
          await options.onWidgetResult?.(execution);
        }
        return { widgets: widgetsOut, aborted: false, durationMs: 1 };
      },
    ),
  };
}

describe('ViewRoutingDashboardQueryService', () => {
  const widgets: DashboardQueryWidgetDefinition[] = [
    { id: 'w1', title: 'Spans', query: { view: 'spans', shape: 'single', metric: 'total_cost' } },
    {
      id: 'w2',
      title: 'Findings',
      query: {
        view: 'findings',
        shape: 'breakdown',
        metric: 'open_findings',
        dimensions: ['finding'],
      },
    },
    {
      id: 'w3',
      title: 'Spans2',
      query: { view: 'spans', shape: 'timeseries', metric: 'total_traces' },
    },
  ];

  it('routes widgets by view and preserves original indices', async () => {
    const spans = fakeService(() => [{ routed: 'spans' }]);
    const findings = fakeService(() => [{ routed: 'findings' }]);
    const service = new ViewRoutingDashboardQueryService({
      spans,
      findings,
    });

    const result = await service.executeWidgetsWithPriorRange('project_1', widgets, 0, 100);

    expect(spans.executeWidgetsWithPriorRange).toHaveBeenCalledOnce();
    expect(findings.executeWidgetsWithPriorRange).toHaveBeenCalledOnce();

    const spansWidgets = spans.executeWidgetsWithPriorRange.mock.calls[0]![1];
    const findingsWidgets = findings.executeWidgetsWithPriorRange.mock.calls[0]![1];
    expect(spansWidgets.map((w) => w.id)).toEqual(['w1', 'w3']);
    expect(findingsWidgets.map((w) => w.id)).toEqual(['w2']);

    expect(result.widgets.map((w) => w.index)).toEqual([0, 1, 2]);
    expect(result.widgets.map((w) => w.widget.id)).toEqual(['w1', 'w2', 'w3']);
  });

  it('reports an error for a view with no registered service', async () => {
    const spans = fakeService(() => []);
    const service = new ViewRoutingDashboardQueryService({ spans });

    const result = await service.executeWidgetsWithPriorRange('project_1', widgets, 0, 100);
    const failures = result.widgets.filter((w) => w.status === 'error');
    expect(failures).toHaveLength(1);
    expect(failures.map((f) => (f.widget as { id: string }).id)).toEqual(['w2']);
  });

  it('forwards onWidgetResult callbacks with remapped indices', async () => {
    const spans = fakeService(() => []);
    const findings = fakeService(() => []);
    const service = new ViewRoutingDashboardQueryService({ spans, findings });
    const seen: number[] = [];

    await service.executeWidgetsWithPriorRange('project_1', widgets, 0, 100, {
      onWidgetResult: (execution) => {
        seen.push(execution.index);
      },
    });

    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2]);
  });
});
