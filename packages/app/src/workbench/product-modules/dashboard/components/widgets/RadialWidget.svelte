<script lang="ts">
  import { ArcChart } from 'layerchart';
  import * as Chart from '$lib/components/ui/chart';
  import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
  import { formatValue } from '../widget-config';

  let {
    widget,
    rows,
  } = $props<{
    widget: QueryWidgetDefinition;
    rows: Record<string, unknown>[];
  }>();

  const metric = $derived(widget.config.query.metric);
  const value = $derived(Number(rows[0]?.metric_value ?? 0));
  const target = $derived(widget.config.presentation.goal?.target ?? 1);
  const progressValue = $derived(Math.max(0, Math.min(value, target)));
  const percentage = $derived(target > 0 ? (value / target) * 100 : 0);
  const data = $derived([
    {
      key: 'progress',
      label: widget.config.presentation.goal?.label ?? 'Goal',
      value: progressValue,
      color: 'var(--color-chart-1)',
    },
  ]);
  const config = {
    progress: {
      label: 'Progress',
      color: 'var(--color-chart-1)',
    },
  } satisfies Chart.ChartConfig;
</script>

<div class="relative min-h-44">
  <Chart.Container {config} class="h-44 w-full aspect-auto" aria-label={`${widget.title} goal progress`}>
    <ArcChart
      {data}
      key="key"
      label="label"
      value="value"
      c="color"
      maxValue={target}
      innerRadius={0.72}
      outerRadius={-10}
      cornerRadius={8}
      range={[-135, 135]}
      tooltipContext={false}
    />
  </Chart.Container>
  <div class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pt-3">
    <span class="font-mono text-heading font-semibold text-foreground">
      {formatValue(value, metric)}
    </span>
    <span class="mt-1 text-caption font-medium text-muted-foreground">
      {percentage.toFixed(1)}% of {formatValue(target, metric)}
    </span>
  </div>
</div>
