<script lang="ts">
  import { agentDisplayLabel } from '@provon/agent-catalog';
  import type {
    DashboardWidgetQueryResult,
    QueryWidgetDefinition,
  } from '@provon/observability/dashboards/definition';
  import DonutWidget from './DonutWidget.svelte';
  import TimeSeriesWidget from './TimeSeriesWidget.svelte';
  import { distributionRows } from './distribution-data';

  let { widget, result }: {
    widget: QueryWidgetDefinition;
    result: DashboardWidgetQueryResult;
  } = $props();

  const labels = $derived(widget.config.presentation.distribution);
  const shareTitle = $derived(labels?.shareTitle ?? 'Share');
  const trendTitle = $derived(labels?.trendTitle ?? 'Trend');
  const { share, trend } = $derived(distributionRows(
    result.rows,
    result.secondaryRows ?? [],
    labels?.remainderLabel,
    widget.config.query.dimensions?.[0] === 'service'
      ? (value) => agentDisplayLabel(value) ?? value
      : undefined,
  ));
  const trendWidget = $derived<QueryWidgetDefinition>({
    ...widget,
    title: trendTitle,
    config: {
      query: widget.config.query,
      presentation: {
        display: 'bar',
        seriesLayout: 'stacked',
        timeZone: widget.config.presentation.timeZone,
      },
    },
  });
</script>

<div class="distribution-panels grid min-h-0 flex-1 gap-3">
  <section class="flex min-h-0 min-w-0 flex-col" aria-label={shareTitle}>
    <div class="flex h-7 shrink-0 items-center text-label font-medium">{shareTitle}</div>
    {#if share.length}
      <DonutWidget {widget} rows={share} centerLabel={labels?.totalLabel} compact />
    {:else}
      <p class="flex min-h-0 flex-1 items-center justify-center py-4 text-center text-label text-muted-foreground">
        No matching data
      </p>
    {/if}
  </section>
  <section class="distribution-trend flex min-h-0 min-w-0 flex-col" aria-label={trendTitle}>
    <div class="flex h-7 shrink-0 items-center text-label font-medium">{trendTitle}</div>
    {#if share.length}
      <TimeSeriesWidget widget={trendWidget} rows={trend} timeBucket={result.timeBucket}
        legend={false} compact rangeNavigator />
    {/if}
  </section>
</div>

<style>
  @container (min-width: 40rem) {
    .distribution-panels { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @container (max-width: 39.999rem) {
    .distribution-panels { grid-template-rows: repeat(2, minmax(0, 1fr)); }
    .distribution-trend :global([data-chart]) { height: 6.5rem; }
  }
</style>
