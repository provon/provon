<script lang="ts">
  import ArrowDownRight from '@lucide/svelte/icons/arrow-down-right';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
  import { formatValue } from '../widget-config';
  import type { WidgetDataCache } from '../dashboard-stream.svelte';
  import MetricReading from './MetricReading.svelte';
  import {
    isFailureCountMetric,
    metricSupportState,
    type MetricSupportTone,
  } from './metric-support';

  let {
    widget,
    dataCache,
    range,
    onDrillDown,
  } = $props<{
    widget: QueryWidgetDefinition;
    dataCache: WidgetDataCache;
    range: string;
    onDrillDown?: () => void;
  }>();

  const metric = $derived(widget.config.query.metric);
  const value = $derived(dataCache.rows[0]?.metric_value);
  const numericValue = $derived(Number(value ?? 0));
  const destructive = $derived(isFailureCountMetric(metric) && numericValue > 0);
  const supportState = $derived(metricSupportState(dataCache.trend, metric, range));

  const toneClass: Record<MetricSupportTone, string> = {
    good: 'text-success-muted-foreground',
    bad: 'text-warning-muted-foreground',
    neutral: 'text-muted-foreground',
  };
</script>

<MetricReading
  value={formatValue(value, metric)}
  tone={destructive ? 'destructive' : 'default'}
  compact={widget.layout.rowSpan === 1}
  valueLabel={onDrillDown ? `View all ${widget.title}` : undefined}
  onValueClick={onDrillDown}
>
  {#snippet support()}
    {#if supportState.kind === 'trend'}
      <div class="flex w-full min-w-0 items-center gap-1.5 text-caption">
        <span class="inline-flex shrink-0 items-center gap-0.5 font-medium tabular-nums {toneClass[supportState.tone]}">
          {#if supportState.direction === 'up'}
            <ArrowUpRight class="size-3" />
          {:else}
            <ArrowDownRight class="size-3" />
          {/if}
          {supportState.value}
        </span>
        <span class="min-w-0 truncate text-muted-foreground">{supportState.context}</span>
      </div>
    {:else if supportState.kind === 'steady'}
      <div class="flex w-full min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
        <span class="shrink-0 font-medium">Steady</span>
        <span class="min-w-0 truncate">{supportState.context}</span>
      </div>
    {:else if supportState.kind === 'new'}
      <span class="text-caption font-medium {toneClass[supportState.tone]}">New</span>
    {/if}
  {/snippet}
</MetricReading>
