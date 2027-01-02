<script lang="ts">
  import { PieChart } from 'layerchart';
  import * as Chart from '$lib/components/ui/chart';
  import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
  import { formatValue } from '../widget-config';
  import { createBreakdownModel } from '../widget-chart-data';

  let {
    widget,
    rows,
    onDrillDown,
    centerLabel = 'Total',
    compact = false,
  } = $props<{
    widget: QueryWidgetDefinition;
    rows: Record<string, unknown>[];
    onDrillDown?: (row?: Record<string, unknown>) => void;
    centerLabel?: string;
    compact?: boolean;
  }>();

  const metric = $derived(widget.config.query.metric);
  const model = $derived(createBreakdownModel(rows));
  const formatAmount = (value: unknown) => formatValue(value, metric);

  // Layerchart's pie series carries the synthetic series key (`category_0`) as
  // its label; show the group label the legend uses instead.
  function seriesLabel(name: string): string {
    return model.points.find((point) => point.key === name || point.label === name)?.label ?? name;
  }
</script>

{#snippet tooltipValue({
  value,
  name,
}: {
  value: unknown;
  name: string;
})}
  <div class="flex min-w-36 items-center justify-between gap-4">
    <span class="truncate text-muted-foreground">{seriesLabel(name)}</span>
    <span class="font-mono font-medium tabular-nums">{formatAmount(value)}</span>
  </div>
{/snippet}

{#snippet chartTooltip()}
  <Chart.Tooltip hideLabel formatter={tooltipValue} />
{/snippet}

<div class="grid items-center gap-3 {compact ? 'min-h-32 grid-cols-[minmax(0,1fr)_minmax(6rem,0.8fr)]' : 'min-h-44 grid-cols-[minmax(0,1fr)_minmax(7rem,0.8fr)]'}">
  <Chart.Container
    config={model.config}
    class="relative w-full aspect-auto {compact ? 'h-32' : 'h-40'}"
    aria-label={`${widget.title} composition`}
  >
    <PieChart
      data={model.points}
      key="key"
      label="label"
      value="value"
      c="color"
      innerRadius={0.62}
      outerRadius={-8}
      cornerRadius={4}
      padAngle={0.02}
      tooltip={chartTooltip}
      onArcClick={onDrillDown ? (_event, detail) => onDrillDown?.(detail.data.source) : undefined}
    />
    <div class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
      <span class="text-caption font-medium text-muted-foreground {compact ? '' : 'order-last'}">
        {centerLabel}
      </span>
      <span class="font-mono font-semibold text-foreground {compact ? 'text-title' : 'text-title-lg'}">
        {formatAmount(model.total)}
      </span>
    </div>
  </Chart.Container>

  <div class="space-y-1.5">
    {#each model.points as point}
      {#snippet legendEntry()}
        <span class="flex min-w-0 items-center gap-1.5">
          <span class="size-2.5 shrink-0 rounded-sm" style={`background:${point.color}`}></span>
          <span class="truncate text-muted-foreground">{point.label}</span>
        </span>
        <span class="shrink-0 font-mono font-medium tabular-nums text-foreground">
          {point.percent.toFixed(1)}%
        </span>
      {/snippet}
      {#if onDrillDown}
        <button
          type="button"
          class="flex w-full items-center justify-between gap-2 text-left text-caption hover:text-primary"
          onclick={() => onDrillDown?.(point.source)}
        >
          {@render legendEntry()}
        </button>
      {:else}
        <div class="flex items-center justify-between gap-2 text-caption" title={point.label}>
          {@render legendEntry()}
        </div>
      {/if}
    {/each}
  </div>
</div>
