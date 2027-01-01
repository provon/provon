import type {
  QueryDefinition,
  WidgetDefinition,
} from '@provon/observability/dashboards/definition';
import { DASHBOARD_BUCKET_MS } from '@provon/observability/dashboards/options';
import type {
  DashboardQueryExecutionOptions,
  DashboardQueryService,
  DashboardWidgetQueryExecution,
} from '@provon/observability/dashboards/query-service';

/** Execute the chart's component queries in one batch and stream one result per widget. */
export async function executeDashboardWidgetQueries(
  service: DashboardQueryService,
  projectId: string,
  widgets: WidgetDefinition[],
  startMs: number,
  endMs: number,
  options: DashboardQueryExecutionOptions,
) {
  const groups = widgets.map((widget, index) => {
    const { query, presentation } = widget.config;
    const distribution = presentation.display === 'distribution_trend';
    const queries = planQueries(query, distribution, startMs, endMs);
    return {
      widget,
      index,
      distribution,
      queries,
      results: new Map<number, DashboardWidgetQueryExecution>(),
    };
  });
  const units = groups.flatMap((group) =>
    group.queries.map((query, slot) => ({
      group,
      slot,
      input: { id: `${group.index}:${slot}`, title: group.widget.title, query },
    })),
  );

  const completed = new Map<number, DashboardWidgetQueryExecution>();
  const execution = await service.executeWidgetsWithPriorRange(
    projectId,
    units.map((unit) => unit.input),
    startMs,
    endMs,
    {
      ...options,
      async onWidgetResult(result) {
        const { group, slot } = units[result.index]!;
        group.results.set(slot, result);
        if (group.results.size < group.queries.length) return;

        const results = group.queries.map((_, index) => group.results.get(index)!);
        const identity = {
          index: group.index,
          widget: {
            id: group.widget.id,
            title: group.widget.title,
            query: group.widget.config.query,
          },
          durationMs: Math.max(...results.map((item) => item.durationMs)),
        };
        const failure = results.find((item) => item.status === 'error');
        const combined: DashboardWidgetQueryExecution = failure
          ? { ...identity, status: 'error', error: failure.error }
          : {
              ...identity,
              status: 'success',
              result: combineRows(
                results.filter((item) => item.status === 'success'),
                group.distribution,
              ),
            };
        completed.set(group.index, combined);
        await options.onWidgetResult?.(combined);
      },
    },
  );
  return { ...execution, widgets: [...completed.values()].sort((a, b) => a.index - b.index) };
}

function planQueries(
  query: QueryDefinition,
  distribution: boolean,
  startMs: number,
  endMs: number,
): QueryDefinition[] {
  const { additionalMetrics, autoTimeBucket, ...primary } = query;
  if (autoTimeBucket) {
    const days = (endMs - startMs) / DASHBOARD_BUCKET_MS.day;
    const hourlyDays = primary.dimensions?.length ? 2 : 90;
    primary.timeBucket =
      startMs === 0 ? 'day' : days <= hourlyDays ? 'hour' : days > 1_460 ? 'week' : 'day';
  }
  if (distribution) {
    const { dimensions: _dimensions, limit: _limit, ...total } = primary;
    return [primary, total];
  }
  return [primary, ...(additionalMetrics ?? []).map((metric) => ({ ...primary, metric }))];
}

function combineRows(
  results: Extract<DashboardWidgetQueryExecution, { status: 'success' }>[],
  distribution: boolean,
) {
  const primary = results[0]!;
  const timeBucket = primary.widget.query.timeBucket;
  return {
    ...primary.result,
    ...(timeBucket && { timeBucket }),
    ...(distribution && { secondaryRows: results[1]!.result.rows }),
    ...(!distribution &&
      results.length > 1 && {
        rows: results.flatMap(({ widget, result }) =>
          result.rows.map((row) => ({ ...row, metric_key: widget.query.metric })),
        ),
      }),
  };
}
