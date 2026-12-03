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
  } = $props<{
    widget: QueryWidgetDefinition;
    rows: Record<string, unknown>[];
    onDrillDown: (row?: Record<string, unknown>) => void;
  }>();

  const metric = $derived(widget.config.query.metric);
  const model = $derived(createBreakdownModel(rows));
</script>

{#snippet tooltipValue({
  value,
  name,
}: {
  value: unknown;
  name: string;
})}
  <div class="flex min-w-36 items-center justify-between gap-4">
    <span class="truncate text-muted-foreground">{name}</span>
    <span class="font-mono font-medium tabular-nums">{formatValue(value, metric)}</span>
  </div>
{/snippet}

{#snippet chartTooltip()}
  <Chart.Tooltip hideLabel formatter={tooltipValue} />
{/snippet}

<div class="grid min-h-44 grid-cols-[minmax(0,1fr)_minmax(7rem,0.8fr)] items-center gap-3">
  <Chart.Container
    config={model.config}
    class="relative h-40 w-full aspect-auto"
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
      onArcClick={(_event, detail) => onDrillDown(detail.data.source)}
    />
    <div class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
      <span class="font-mono text-title-lg font-semibold text-foreground">
        {formatValue(model.total, metric)}
      </span>
      <span class="text-caption font-medium text-muted-foreground">
        Total
      </span>
    </div>
  </Chart.Container>

  <div class="space-y-1.5">
    {#each model.points as point}
      <button
        type="button"
        class="flex w-full items-center justify-between gap-2 text-left text-caption hover:text-primary"
        onclick={() => onDrillDown(point.source)}
      >
        <span class="flex min-w-0 items-center gap-1.5">
          <span class="size-2.5 shrink-0 rounded-sm" style={`background:${point.color}`}></span>
          <span class="truncate text-muted-foreground">{point.label}</span>
        </span>
        <span class="shrink-0 font-mono font-medium tabular-nums text-foreground">
          {point.percent.toFixed(1)}%
        </span>
      </button>
    {/each}
  </div>
</div>
