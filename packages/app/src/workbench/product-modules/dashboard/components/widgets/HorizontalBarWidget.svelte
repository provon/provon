<script lang="ts">
  import { BarChart } from 'layerchart';
  import * as Chart from '$lib/components/ui/chart';
  import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
  import ResponsiveCartesianChart from '../ResponsiveCartesianChart.svelte';
  import { fitAxisLabel } from '../cartesian-chart-layout';
  import { formatMetricLabel, formatValue } from '../widget-config';
  import { createBreakdownModel } from '../widget-chart-data';

  let {
    widget,
    rows,
    onDrillDown,
  } = $props<{
    widget: QueryWidgetDefinition;
    rows: Record<string, unknown>[];
    onDrillDown: (row?: Record<string, unknown>) => void;
  }>();

  const metric = $derived(widget.config.query.metric);
  const model = $derived(createBreakdownModel(rows));
  const config = $derived({
    value: {
      label: formatMetricLabel(metric),
      color: 'var(--color-chart-1)',
    },
  } satisfies Chart.ChartConfig);
  const chartHeight = $derived(Math.max(150, model.points.length * 34));
  const valueAxisEdgeLabels = $derived.by((): readonly [string, string] => {
    const maxValue = Math.max(0, ...model.points.map((point) => point.value));
    return [formatValue(0, metric), formatValue(maxValue, metric)];
  });
</script>

{#snippet tooltipValue({
  value,
  name,
}: {
  value: unknown;
  name: string;
})}
  <div class="flex min-w-32 items-center justify-between gap-4">
    <span class="truncate text-muted-foreground">{name}</span>
    <span class="font-mono font-medium tabular-nums">{formatValue(value, metric)}</span>
  </div>
{/snippet}

{#snippet chartTooltip()}
  <Chart.Tooltip hideLabel formatter={tooltipValue} />
{/snippet}

<ResponsiveCartesianChart
  horizontalAxis={{ edgeLabels: valueAxisEdgeLabels, minTickSpacing: 96, maxTickCount: 4 }}
  verticalAxis={{
    labels: model.points.map((point) => point.label),
    minLabelWidth: 60,
    maxLabelWidth: 176,
  }}
  top={4}
>
  {#snippet children(layout)}
    <Chart.Container
      {config}
      class="w-full aspect-auto"
      style={`height:${chartHeight}px`}
      aria-label={`${widget.title} category ranking`}
    >
      <BarChart
        data={model.points}
        orientation="horizontal"
        x="value"
        y="label"
        xDomain={[0, null]}
        padding={layout.padding}
        series={[
          {
            key: 'value',
            value: 'value',
            color: 'var(--color-chart-1)',
          },
        ]}
        bandPadding={0.28}
        axis
        grid={{
          xTicks: layout.horizontalTickCount,
          x: { class: 'stroke-border/60', style: 'stroke-dasharray: 3 3' },
        }}
        tooltip={chartTooltip}
        onBarClick={(_event, detail) => onDrillDown(detail.data.source)}
        props={{
          bars: { radius: 3, strokeWidth: 0 },
          xAxis: {
            format: (value: unknown) => formatValue(value, metric),
            ticks: layout.horizontalTickCount,
          },
          yAxis: {
            format: (value: unknown) => fitAxisLabel(String(value), layout.verticalLabelWidth),
          },
        }}
      />
    </Chart.Container>
  {/snippet}
</ResponsiveCartesianChart>
