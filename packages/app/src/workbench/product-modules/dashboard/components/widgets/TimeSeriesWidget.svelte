<script lang="ts">
  import { AreaChart, BarChart, LineChart } from 'layerchart';
  import * as Chart from '$lib/components/ui/chart';
  import type { QueryWidgetDefinition, TimeBucket } from '@provon/observability/dashboards/definition';
  import ResponsiveCartesianChart from '../ResponsiveCartesianChart.svelte';
  import { selectEvenlySpacedTicks } from '../cartesian-chart-layout';
  import { formatValue } from '../widget-config';
  import { createTimeSeriesModel, timeSeriesValueDomain } from '../widget-chart-data';
  import ChartRangeNavigator from './ChartRangeNavigator.svelte';

  let {
    widget,
    rows,
    legend,
    timeBucket,
    compact = false,
    rangeNavigator = false,
  } = $props<{
    widget: QueryWidgetDefinition;
    rows: Record<string, unknown>[];
    legend?: boolean;
    timeBucket?: TimeBucket;
    compact?: boolean;
    rangeNavigator?: boolean;
  }>();

  const metric = $derived(widget.config.query.metric);
  const model = $derived(createTimeSeriesModel(widget, rows));
  const utc = $derived(widget.config.presentation.timeZone === 'UTC');
  const bucket = $derived(timeBucket ?? widget.config.query.timeBucket);
  const timeOnly = $derived.by(() => {
    if (!widget.config.query.autoTimeBucket || rangeNavigator || bucket !== 'hour' || !model.points.length) return false;
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeZone: utc ? 'UTC' : undefined });
    return date.format(model.points[0]!.time_key) === date.format(model.points.at(-1)!.time_key);
  });
  let visibleRange = $state<[number, number] | null>(null);
  const lastPoint = $derived(model.points.length - 1);
  const showRangeNavigator = $derived(rangeNavigator && lastPoint > 0);
  const navigatorRange = $derived<[number, number]>([
    Math.min(visibleRange?.[0] ?? 0, lastPoint),
    Math.min(visibleRange?.[1] ?? lastPoint, lastPoint),
  ]);
  const points = $derived(showRangeNavigator && visibleRange
    ? model.points.slice(navigatorRange[0], navigatorRange[1] + 1)
    : model.points);
  const navigatorPoints = $derived(showRangeNavigator
    ? model.points.map((point) => ({
        time: point.time_key,
        total: model.series.reduce((total, item) => total + point[item.key]!, 0),
      }))
    : []);
  const seriesLayout = $derived(
    widget.config.presentation.seriesLayout === 'normalized'
      ? 'stackExpand'
      : widget.config.presentation.seriesLayout === 'stacked'
        ? 'stack'
        : 'overlap',
  );
  const showLegend = $derived(legend ?? model.series.length > 1);
  const axisDateLabels = $derived.by((): readonly [string, string] => {
    if (model.points.length === 0) return ['', ''];
    return [
      formatAxisDate(model.points[0]!.time_key),
      formatAxisDate(model.points.at(-1)!.time_key),
    ];
  });
  const valueDomain = $derived(timeSeriesValueDomain(points, model.series, widget.config.presentation.seriesLayout));
  // Keep chart insets stable while dragging so the navigator doesn't move under the pointer.
  const valueAxisLabels = $derived((showRangeNavigator
    ? timeSeriesValueDomain(model.points, model.series, widget.config.presentation.seriesLayout)
    : valueDomain).map(formatAxisValue));

  function setVisibleRange([start, end]: number[]) {
    if (start === undefined || end === undefined) return;
    visibleRange = start === 0 && end === lastPoint ? null : [start, end];
  }

  function formatTooltipDate(value: unknown): string {
    const date = new Date(Number(value));
    if (bucket === 'hour') {
      return date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: utc ? 'UTC' : undefined,
      });
    }
    return date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      timeZone: utc ? 'UTC' : undefined,
    });
  }

  function formatAxisDate(value: unknown): string {
    const date = new Date(Number(value));
    const month = String((utc ? date.getUTCMonth() : date.getMonth()) + 1).padStart(2, '0');
    const day = String(utc ? date.getUTCDate() : date.getDate()).padStart(2, '0');
    if (bucket === 'hour') {
      const hour = String(utc ? date.getUTCHours() : date.getHours()).padStart(2, '0');
      const minute = String(utc ? date.getUTCMinutes() : date.getMinutes()).padStart(2, '0');
      return timeOnly ? `${hour}:${minute}` : `${month}/${day} ${hour}:${minute}`;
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
  verticalAxis={{ labels: valueAxisLabels, minLabelWidth: showRangeNavigator ? 48 : 28, maxLabelWidth: 72 }}
  bottom={showLegend ? 48 : 24}
>
  {#snippet children(layout)}
    {@const xAxisTicks = selectEvenlySpacedTicks(
      points.map((point) => point.time_key),
      layout.horizontalTickCount,
    )}
    <Chart.Container
      config={model.config}
      class="w-full aspect-auto {compact ? 'h-32' : 'h-44'}"
      aria-label={`${widget.title} over time`}
    >
      {#if widget.config.presentation.display === 'area'}
        <AreaChart
          data={points}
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
          data={points}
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
          data={points}
          x="time_key"
          series={model.series}
          yDomain={valueDomain}
          padding={layout.padding}
          axis
          grid={{ yTicks: 4, y: { class: 'stroke-border/60', style: 'stroke-dasharray: 3 3' } }}
          legend={showLegend}
          points={points.length <= 12}
          tooltip={chartTooltip}
          props={{
            spline: { strokeWidth: 2.25 },
            xAxis: { format: formatAxisDate, ticks: xAxisTicks },
            yAxis: { format: formatAxisValue },
          }}
        />
      {/if}
    </Chart.Container>
    {#if showRangeNavigator}
      <ChartRangeNavigator
        points={navigatorPoints}
        padding={layout.padding}
        value={navigatorRange}
        formatDate={formatTooltipDate}
        onChange={setVisibleRange}
      />
    {/if}
  {/snippet}
</ResponsiveCartesianChart>
