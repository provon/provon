<script lang="ts">
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import { Button } from '$lib/components/ui/button';
  import * as Table from '$lib/components/ui/table';
  import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
  import { dashboardTablePreviewLimit, type DashboardMode } from '../dashboard-layout';
  import { formatValue, metricIsAdditive } from '../widget-config';

  let {
    widget,
    rows,
    mode,
    onDrillDown,
  } = $props<{
    widget: QueryWidgetDefinition;
    rows: Record<string, unknown>[];
    mode: DashboardMode;
    onDrillDown: (row?: Record<string, unknown>) => void;
  }>();

  const metric = $derived(widget.config.query.metric);
  const showShare = $derived(metricIsAdditive(metric));
  const previewLimit = $derived(dashboardTablePreviewLimit(mode));
  const visibleRows = $derived(
    previewLimit === null ? rows : rows.slice(0, previewLimit),
  );
  const hiddenRowCount = $derived(Math.max(0, rows.length - visibleRows.length));
  const maxValue = $derived(
    Math.max(
      ...rows.map((row: Record<string, unknown>) => Number(row.metric_value ?? 0)),
      1,
    ),
  );
  const totalValue = $derived(
    rows.reduce(
      (sum: number, row: Record<string, unknown>) => sum + Number(row.metric_value ?? 0),
      0,
    ),
  );
</script>

<div class="shrink-0 bg-card">
  <Table.Root>
    <Table.Header class="[&_tr]:border-b-0">
      <Table.Row class="border-b-0 hover:bg-transparent">
        <Table.Head class="h-6 py-0 pl-4 text-caption font-medium text-muted-foreground">
          Dimension
        </Table.Head>
        <Table.Head class="h-6 py-0 pr-4 text-right text-caption font-medium text-muted-foreground">
          Value
        </Table.Head>
      </Table.Row>
    </Table.Header>
  </Table.Root>
</div>
<div
  data-widget-table-scroll
  class="min-h-0 flex-1 {mode === 'interactive' ? 'overflow-visible' : 'overflow-auto overscroll-contain'}"
>
  <Table.Root>
    <Table.Body>
      {#each visibleRows as row}
        {@const value = Number(row.metric_value ?? 0)}
        {@const percentOfMax = (value / maxValue) * 100}
        {@const percentOfTotal = totalValue > 0 ? (value / totalValue) * 100 : 0}
        <Table.Row class="border-b-0 transition-colors hover:bg-muted/30">
          <Table.Cell class="py-1 pl-4">
            <div class="flex flex-col gap-0.5">
              <button
                type="button"
                class="group/drill flex max-w-[240px] items-center gap-1 truncate text-left font-mono text-label font-medium text-foreground hover:text-primary"
                title={`Open sessions for ${String(row.group_key ?? '')}`}
                onclick={() => onDrillDown(row)}
              >
                <span class="truncate">{row.group_key ?? '—'}</span>
                <ExternalLink class="size-3 shrink-0 opacity-0 transition-opacity group-hover/drill:opacity-100" />
              </button>
              <div class="flex h-1 w-36 overflow-hidden rounded-full bg-muted/60 dark:bg-muted/30">
                <div class="h-full rounded-full bg-primary/70" style={`width:${percentOfMax}%`}></div>
              </div>
            </div>
          </Table.Cell>
          <Table.Cell class="shrink-0 py-1 pr-4 text-right">
            <div class="flex flex-col items-end">
              <span class="font-mono text-label font-medium text-foreground">
                {formatValue(value, metric)}
              </span>
              {#if showShare}
                <span class="mt-0.5 text-caption font-medium text-muted-foreground">
                  {percentOfTotal.toFixed(1)}% of total
                </span>
              {/if}
            </div>
          </Table.Cell>
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
</div>
{#if hiddenRowCount > 0}
  <div class="flex shrink-0 items-center justify-between px-4 py-2">
    <span class="text-caption text-muted-foreground">
      {hiddenRowCount} more row{hiddenRowCount === 1 ? '' : 's'}
    </span>
    <Button
      variant="ghost"
      size="xs"
      class="h-6 gap-1 rounded-md px-2 text-caption font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
      onclick={() => onDrillDown()}
    >
      <ExternalLink class="size-3" /> View all
    </Button>
  </div>
{/if}
