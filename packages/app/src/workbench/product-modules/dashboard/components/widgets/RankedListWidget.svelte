<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
  import {
    breakdownToneDotClass,
    createBreakdownItems,
    type BreakdownItem,
  } from '../breakdown-model';
  import { formatRelativeTime } from './time-format';

  let { widget, rows, onDrillDown } = $props<{
    widget: QueryWidgetDefinition;
    rows: Record<string, unknown>[];
    onDrillDown?: (row?: Record<string, unknown>) => void;
  }>();
  const items = $derived(createBreakdownItems(widget, rows));
  const rowClass = 'flex w-full min-w-0 items-center gap-2.5 rounded-md px-3 py-2 text-left';

  function rowTitle(item: BreakdownItem): string {
    const parts = [item.label];
    const lastSeen = Number(item.source.last_seen_at);
    if (lastSeen > 0) parts.push(`Last seen ${formatRelativeTime(lastSeen)}`);
    return parts.join(' · ');
  }
</script>

<div class="flex min-h-0 flex-1 flex-col overflow-hidden">
  {#if items.length === 0}
    <div class="flex flex-1 flex-col items-center justify-center gap-1 p-4 text-center">
      <p class="text-label font-medium">No matching results</p>
      <p class="text-caption text-muted-foreground">Try another range or adjust the filters.</p>
    </div>
  {:else}
    {#snippet rowContent(item: BreakdownItem)}
      <span class="size-1.5 shrink-0 rounded-full {breakdownToneDotClass[item.tone]}" aria-hidden="true"></span>
      <span class="min-w-0 flex-1 truncate text-label font-medium leading-5 text-foreground" title={item.label}>{item.label}</span>
      <span class="shrink-0 text-caption tabular-nums text-muted-foreground">
        {#if item.metaLabel}{item.metaLabel} · {/if}{item.valueLabel || item.formattedValue}
      </span>
      {#if onDrillDown}<ChevronRight class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />{/if}
    {/snippet}
    <ul class="min-h-0 flex-1 overflow-y-auto px-2 pb-1" aria-label={widget.title}>
      {#each items as item (item.key)}
        <li>
          {#if onDrillDown}
            <button type="button" data-list-row class="{rowClass} hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/30" title={rowTitle(item)} onclick={() => onDrillDown?.(item.source)}>{@render rowContent(item)}</button>
          {:else}
            <div data-list-row class={rowClass} title={rowTitle(item)}>{@render rowContent(item)}</div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>
