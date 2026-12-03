<script lang="ts">
  import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
  import { breakdownToneDotClass, breakdownTotal, createBreakdownItems } from '../breakdown-model';
  import { formatValue } from '../widget-config';
  import MetricReading from './MetricReading.svelte';

  let { widget, rows, onDrillDown } = $props<{
    widget: QueryWidgetDefinition;
    rows: Record<string, unknown>[];
    onDrillDown?: (row?: Record<string, unknown>) => void;
  }>();

  const items = $derived(createBreakdownItems(widget, rows));
  const total = $derived(breakdownTotal(items));
  const visibleItems = $derived(items.slice(0, 3));
  const hiddenCount = $derived(Math.max(0, items.length - visibleItems.length));
  const segments = $derived.by(() => {
    const denominator = total ?? 0;
    if (denominator <= 0) return [];
    return items
      .filter((item) => item.value !== null && item.value > 0)
      .map((item) => ({
        key: item.key,
        tone: item.tone,
        share: (item.value as number) / denominator,
      }));
  });
</script>

<MetricReading
  value={total === null ? '—' : formatValue(total, widget.config.query.metric)}
  compact={widget.layout.rowSpan === 1}
  valueLabel={onDrillDown ? `View all ${widget.title}` : undefined}
  onValueClick={onDrillDown}
>
  {#snippet support()}
    {#if segments.length > 0}
      <div class="flex h-6 w-full flex-col justify-center gap-1">
        <div class="flex h-1 w-full gap-0.5" aria-hidden="true">
          {#each segments as segment (segment.key)}
            <span
              class="h-1 rounded-full {breakdownToneDotClass[segment.tone]}"
              style={`flex-grow:${segment.share};flex-basis:0%`}
            ></span>
          {/each}
        </div>
        <div class="flex w-full min-w-0 items-center gap-x-3 overflow-hidden text-caption">
          {#each visibleItems as item (item.key)}
            {#if onDrillDown}
              <button
                type="button"
                class="inline-flex min-w-0 items-center gap-1.5 rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                title={`View ${item.label}`}
                onclick={() => onDrillDown(item.source)}
              >
                <span class="size-1.5 shrink-0 rounded-full {breakdownToneDotClass[item.tone]}" aria-hidden="true"></span>
                <span class="truncate text-muted-foreground">{item.label}</span>
                <span class="shrink-0 font-medium tabular-nums text-foreground">{item.formattedValue}</span>
              </button>
            {:else}
              <span class="inline-flex min-w-0 items-center gap-1.5">
                <span class="size-1.5 shrink-0 rounded-full {breakdownToneDotClass[item.tone]}" aria-hidden="true"></span>
                <span class="truncate text-muted-foreground">{item.label}</span>
                <span class="shrink-0 font-medium tabular-nums text-foreground">{item.formattedValue}</span>
              </span>
            {/if}
          {/each}
          {#if hiddenCount > 0}
            <span class="shrink-0 text-muted-foreground">+{hiddenCount}</span>
          {/if}
        </div>
      </div>
    {/if}
  {/snippet}
</MetricReading>
