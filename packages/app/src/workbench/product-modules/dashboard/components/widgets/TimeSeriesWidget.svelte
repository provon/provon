<script lang="ts">
  import { AreaChart, BarChart, LineChart } from 'layerchart';
  import * as Chart from '$lib/components/ui/chart';
  import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
  import ResponsiveCartesianChart from '../ResponsiveCartesianChart.svelte';
  import { selectEvenlySpacedTicks } from '../cartesian-chart-layout';
  import { formatValue, widgetTimeBucket } from '../widget-config';
  import { createTimeSeriesModel, timeSeriesValueDomain } from '../widget-chart-data';

  let {
    widget,
    rows,
  } = $props<{
    widget: QueryWidgetDefinition;
    rows: Record<string, unknown>[];
  }>();

  const metric = $derived(widget.config.query.metric);
  const model = $derived(createTimeSeriesModel(widget, rows));
  const seriesLayout = $derived(
    widget.config.presentation.seriesLayout === 'normalized'
      ? 'stackExpand'
      : widget.config.presentation.seriesLayout === 'stacked'
        ? 'stack'
        : 'overlap',
  );
  const showLegend = $derived(model.series.length > 1);
  const axisDateLabels = $derived.by((): readonly [string, string] => {
    if (model.points.length === 0) return ['', ''];
    return [
      formatAxisDate(model.points[0]!.time_key),
      formatAxisDate(model.points.at(-1)!.time_key),
    ];
  });
  const valueDomain = $derived(timeSeriesValueDomain(model.points, model.series, widget.config.presentation.seriesLayout));
  const valueAxisLabels = $derived(valueDomain.map(formatAxisValue));

  function formatTooltipDate(value: unknown): string {
    const date = new Date(Number(value));
    if (widgetTimeBucket(widget) === 'hour') {
      return date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
    return date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  }

  function formatAxisDate(value: unknown): string {
    const date = new Date(Number(value));
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    if (widgetTimeBucket(widget) === 'hour') {
      const hour = String(date.getHours()).padStart(2, '0');
      const minute = String(date.getMinutes()).padStart(2, '0');
      return `${month}/${day} ${hour}:${minute}`;
    }
    return `${month}/${day}`;
  }

  function formatAxisValue(value: unknown): string {
    if (widget.config.presentation.seriesLayout === 'normalized') {
      return `${Math.round(Number(value) * 100)}%`;
    }
    return formatValue(value, metric);
  }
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
  <Chart.Tooltip labelFormatter={formatTooltipDate} formatter={tooltipValue} />
{/snippet}

<ResponsiveCartesianChart
  horizontalAxis={{ edgeLabels: axisDateLabels, minTickSpacing: 96, maxTickCount: 6 }}
  verticalAxis={{ labels: valueAxisLabels, minLabelWidth: 28, maxLabelWidth: 72 }}
  bottom={showLegend ? 48 : 24}
>
  {#snippet children(layout)}
    {@const xAxisTicks = selectEvenlySpacedTicks(
      model.points.map((point) => point.time_key),
      layout.horizontalTickCount,
    )}
    <Chart.Container
      config={model.config}
      class="h-44 w-full aspect-auto"
      aria-label={`${widget.title} over time`}
    >
      {#if widget.config.presentation.display === 'area'}
        <AreaChart
          data={model.points}
          x="time_key"
          series={model.series}
          seriesLayout={seriesLayout}
          yDomain={valueDomain}
          padding={layout.padding}
          axis
          grid={{ yTicks: 4, y: { class: 'stroke-border/60', style: 'stroke-dasharray: 3 3' } }}
          legend={showLegend}
          tooltip={chartTooltip}
          props={{
            area: { opacity: 0.35 },
            xAxis: { format: formatAxisDate, ticks: xAxisTicks },
            yAxis: { format: formatAxisValue },
          }}
        />
      {:else if widget.config.presentation.display === 'bar'}
        <BarChart
          data={model.points}
          x="time_key"
          series={model.series}
          seriesLayout={seriesLayout}
          yDomain={valueDomain}
          padding={layout.padding}
          bandPadding={0.16}
          axis
          grid={{ yTicks: 4, y: { class: 'stroke-border/60', style: 'stroke-dasharray: 3 3' } }}
          legend={showLegend}
          tooltip={chartTooltip}
          props={{
            bars: { radius: 3, strokeWidth: 0 },
            xAxis: { format: formatAxisDate, ticks: xAxisTicks },
            yAxis: { format: formatAxisValue },
          }}
        />
      {:else}
        <LineChart
          data={model.points}
          x="time_key"
          series={model.series}
          yDomain={valueDomain}
          padding={layout.padding}
          axis
          grid={{ yTicks: 4, y: { class: 'stroke-border/60', style: 'stroke-dasharray: 3 3' } }}
          legend={showLegend}
          points={model.points.length <= 12}
          tooltip={chartTooltip}
          props={{
            spline: { strokeWidth: 2.25 },
            xAxis: { format: formatAxisDate, ticks: xAxisTicks },
            yAxis: { format: formatAxisValue },
          }}
        />
      {/if}
    </Chart.Container>
  {/snippet}
</ResponsiveCartesianChart>
