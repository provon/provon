<script lang="ts">
  import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
  import type { DashboardMode } from './dashboard-layout';
  import type { WidgetDataCache } from './dashboard-stream.svelte';
  import DonutWidget from './widgets/DonutWidget.svelte';
  import HorizontalBarWidget from './widgets/HorizontalBarWidget.svelte';
  import MetricValueWidget from './widgets/MetricValueWidget.svelte';
  import BreakdownSummaryWidget from './widgets/BreakdownSummaryWidget.svelte';
  import RankedListWidget from './widgets/RankedListWidget.svelte';
  import RadialWidget from './widgets/RadialWidget.svelte';
  import TableWidget from './widgets/TableWidget.svelte';
  import TimeSeriesWidget from './widgets/TimeSeriesWidget.svelte';
  import DistributionTrendWidget from './widgets/DistributionTrendWidget.svelte';

  let {
    widget,
    dataCache,
    range,
    mode,
    onDrillDown,
  } = $props<{
    widget: QueryWidgetDefinition;
    dataCache: WidgetDataCache;
    range: string;
    mode: DashboardMode;
    onDrillDown: (row?: Record<string, unknown>) => void;
  }>();

  const compact = $derived(widget.layout.rowSpan === 1);
</script>

{#if dataCache.status === 'loading'}
  <div class="flex min-h-0 flex-1 flex-col {compact ? 'justify-center gap-1.5' : 'items-center justify-center gap-3'} animate-pulse">
    {#if compact}
      <div class="h-8 w-24 rounded-md bg-muted/65"></div>
      <div class="flex h-6 items-center">
        <div class="h-4 w-32 rounded-md bg-muted/40"></div>
      </div>
    {:else}
      <div class="h-10 w-32 rounded-md bg-muted/65"></div>
      <div class="h-4 w-24 rounded-md bg-muted/40"></div>
    {/if}
  </div>
{:else if dataCache.status === 'error'}
  <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 text-center">
    <span class="text-label font-medium text-foreground" title={dataCache.error}>Couldn't load data</span>
    <span class="text-caption text-muted-foreground">Refresh to try again.</span>
  </div>
{:else if widget.config.presentation.display === 'distribution_trend'}
  <DistributionTrendWidget {widget} result={dataCache} />
{:else if widget.config.presentation.display === 'summary'}
  <BreakdownSummaryWidget {widget} rows={dataCache.rows} {onDrillDown} />
{:else if widget.config.presentation.display === 'list'}
  <RankedListWidget {widget} rows={dataCache.rows} {onDrillDown} />
{:else if widget.config.presentation.display === 'metric'}
  <MetricValueWidget {widget} {dataCache} {range} onDrillDown={() => onDrillDown()} />
{:else if dataCache.rows.length === 0}
  <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 text-center">
    <span class="text-label font-medium text-foreground">No matching data</span>
    <span class="text-caption text-muted-foreground">Adjust the range or filters.</span>
  </div>
{:else if widget.config.presentation.display === 'line' || widget.config.presentation.display === 'area' || widget.config.presentation.display === 'bar'}
  <TimeSeriesWidget {widget} rows={dataCache.rows} timeBucket={dataCache.timeBucket} />
{:else if widget.config.presentation.display === 'horizontal_bar'}
  <HorizontalBarWidget {widget} rows={dataCache.rows} {onDrillDown} />
{:else if widget.config.presentation.display === 'donut'}
  <DonutWidget {widget} rows={dataCache.rows} {onDrillDown} />
{:else if widget.config.presentation.display === 'radial'}
  <RadialWidget {widget} rows={dataCache.rows} />
{:else}
  <TableWidget {widget} rows={dataCache.rows} {mode} {onDrillDown} />
{/if}
