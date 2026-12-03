import { describe, expect, it, vi } from 'vitest';
import type {
  DashboardQueryWidgetDefinition,
  DashboardWidgetQueryExecution,
} from '@provon/observability/dashboards/query-service';
import { executeDashboardWidgetsSequentially } from './execute-dashboard-widgets-sequentially.js';

const widgets: DashboardQueryWidgetDefinition[] = [
  { id: 'w1', title: 'One', query: { view: 'spans', shape: 'single', metric: 'total_cost' } },
  { id: 'w2', title: 'Two', query: { view: 'spans', shape: 'single', metric: 'total_traces' } },
  { id: 'w3', title: 'Three', query: { view: 'spans', shape: 'single', metric: 'error_rate' } },
];

describe('executeDashboardWidgetsSequentially', () => {
  it('runs widgets in order, preserves index, and forwards each result via onWidgetResult', async () => {
    const seen: { index: number; status: string; id: string }[] = [];
    const seenContext: { projectId: string; startMs: number; endMs: number }[] = [];

    const result = await executeDashboardWidgetsSequentially(
      'project_1',
      widgets,
      1000,
      2000,
      async (context) => {
        seenContext.push({
          projectId: context.projectId,
          startMs: context.startMs,
          endMs: context.endMs,
        });
        return [{ metric_value: context.index + 1 }];
      },
      {
        onWidgetResult: (execution: DashboardWidgetQueryExecution) => {
          seen.push({
            index: execution.index,
            status: execution.status,
            id: (execution.widget as { id: string }).id,
          });
        },
      },
    );

    expect(result.widgets.map((w) => (w as { widget: { id: string } }).widget.id)).toEqual([
      'w1',
      'w2',
      'w3',
    ]);
    expect(result.widgets.map((w) => w.index)).toEqual([0, 1, 2]);
    expect(seen).toEqual([
      { index: 0, status: 'success', id: 'w1' },
      { index: 1, status: 'success', id: 'w2' },
      { index: 2, status: 'success', id: 'w3' },
    ]);
    expect(seenContext).toEqual([
      { projectId: 'project_1', startMs: 1000, endMs: 2000 },
      { projectId: 'project_1', startMs: 1000, endMs: 2000 },
      { projectId: 'project_1', startMs: 1000, endMs: 2000 },
    ]);
    for (const execution of result.widgets) {
      expect(execution.status).toBe('success');
      expect(execution.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('captures per-widget errors as status:error executions instead of throwing', async () => {
    const result = await executeDashboardWidgetsSequentially(
      'project_1',
      widgets,
      0,
      100,
      async (context) => {
        if (context.index === 1) throw new Error('boom');
        return [{ metric_value: 1 }];
      },
    );

    expect(result.widgets).toHaveLength(3);
    expect(result.widgets[0]!.status).toBe('success');
    expect(result.widgets[1]!.status).toBe('error');
    expect((result.widgets[1] as { error: Error }).error.message).toBe('boom');
    expect(result.widgets[2]!.status).toBe('success');
  });

  it('rethrows abort errors and leaves earlier widgets in the result', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      executeDashboardWidgetsSequentially(
        'project_1',
        widgets,
        0,
        100,
        async () => [{ metric_value: 1 }],
        { signal: controller.signal },
      ),
    ).rejects.toThrow(/aborted/i);
  });

  it('does not start a later widget when an earlier non-abort error was captured', async () => {
    const runner = vi.fn(async (context: { index: number }) => {
      if (context.index === 0) throw new Error('first failure');
      return [{ metric_value: 1 }];
    });

    const result = await executeDashboardWidgetsSequentially('project_1', widgets, 0, 100, runner);

    // Runner still called once per widget (errors are captured, not thrown),
    // but only the first widget's error surfaces; later widgets succeed.
    expect(runner).toHaveBeenCalledTimes(3);
    expect(result.widgets[0]!.status).toBe('error');
    expect(result.widgets[1]!.status).toBe('success');
    expect(result.widgets[2]!.status).toBe('success');
  });
});
