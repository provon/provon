<script lang="ts">
  import { browser } from '$app/environment';
  import ChartColumn from '@lucide/svelte/icons/chart-column';
  import AlertTriangle from '@lucide/svelte/icons/alert-triangle';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import { onMount, type Component } from 'svelte';
  import { BarChart } from 'layerchart';
  import * as Chart from '$lib/components/ui/chart';
  import * as Collapsible from '$lib/components/ui/collapsible';

  export interface VolumePoint {
    time: number;
    total: number;
    [key: string]: number;
  }

  export interface VolumeSeries {
    key: string;
    label: string;
    color: string;
    dotClass: string;
  }

  let {
    title,
    itemLabel,
    points,
    rangeStart,
    rangeEnd,
    series,
    loading = false,
    error = null,
    emptyMessage,
    preferenceKey,
    icon: Icon = ChartColumn,
  }: {
    title: string;
    itemLabel: string;
    points: VolumePoint[];
    rangeStart: number;
    rangeEnd: number;
    series: VolumeSeries[];
    loading?: boolean;
    error?: string | null;
    emptyMessage: string;
    preferenceKey: string;
    icon?: Component<{ class?: string }>;
  } = $props();

  let expanded = $state(false);
  let preferenceReady = $state(false);
  const maxCount = $derived(Math.max(1, ...points.map((point) => point.total)));
  const seriesCounts = $derived(
    series.map((item) => ({
      ...item,
      count: points.reduce((sum, point) => sum + Number(point[item.key] ?? 0), 0),
    })),
  );
  const totalCount = $derived(points.reduce((sum, point) => sum + point.total, 0));
  const chartConfig = $derived(
    Object.fromEntries(
      series.map((item) => [item.key, { label: item.label, color: item.color }]),
    ) as Chart.ChartConfig,
  );
  const chartSeries = $derived(
    series.map((item) => ({
      key: item.key,
      value: item.key,
      color: `var(--color-${item.key})`,
    })),
  );
  const ariaSummary = $derived(
    seriesCounts.map((item) => `${item.count} ${item.label.toLowerCase()}`).join(' and '),
  );

  function formatBucketTime(timestamp: number): string {
    const rangeMs = rangeEnd - rangeStart;
    if (rangeMs <= 48 * 60 * 60 * 1_000) {
      return new Date(timestamp).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
    return new Date(timestamp).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  }

  function formatTooltipLabel(value: unknown, payload: Array<{ value?: unknown }>): string {
    const total = payload.reduce((sum, item) => sum + Number(item.value ?? 0), 0);
    return `${formatBucketTime(Number(value))} · ${total} ${total === 1 ? itemLabel : `${itemLabel}s`}`;
  }

  $effect(() => {
    const current = expanded;
    if (!browser || !preferenceReady) return;
    window.localStorage.setItem(preferenceKey, String(current));
  });

  onMount(() => {
    const storedPreference = window.localStorage.getItem(preferenceKey);
    expanded =
      storedPreference === null
        ? window.matchMedia('(min-height: 900px)').matches
        : storedPreference === 'true';
    preferenceReady = true;
  });
</script>

{#snippet chartTooltip()}
  <Chart.Tooltip labelFormatter={formatTooltipLabel} />
{/snippet}

<Collapsible.Root bind:open={expanded}>
  <section class="rounded-lg border border-border bg-card" aria-label={title}>
    <Collapsible.Trigger
      class="flex h-10 w-full items-center justify-between gap-3 px-3 text-left transition-colors hover:bg-sidebar-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring {expanded ? 'rounded-t-lg' : 'rounded-lg'}"
      aria-label={expanded ? `Collapse ${title.toLowerCase()} chart` : `Expand ${title.toLowerCase()} chart`}
    >
      <div class="flex items-center gap-2">
        <Icon class="size-4 text-muted-foreground" />
        <h2 class="m-0 text-subhead font-semibold text-foreground">{title}</h2>
      </div>
      <div class="flex min-w-0 items-center gap-3">
        {#if loading && points.length === 0}
          <span class="text-label text-muted-foreground">Loading...</span>
        {:else if error}
          <span class="hidden items-center gap-1.5 text-label text-destructive sm:flex">
            <AlertTriangle class="size-3.5" />
            Statistics unavailable
          </span>
        {:else}
          {#each seriesCounts as item (item.key)}
            <span class="hidden items-center gap-1.5 text-label text-muted-foreground sm:flex">
              <span class={`size-2 rounded-sm ${item.dotClass}`}></span>
              {item.count} {item.label.toLowerCase()}
            </span>
          {/each}
        {/if}
        <ChevronDown class="size-4 shrink-0 text-muted-foreground transition-transform {expanded ? 'rotate-180' : ''}" />
      </div>
    </Collapsible.Trigger>

    <Collapsible.Content>
      <div class="px-3 pb-2 pt-1.5">
        {#if loading && points.length === 0}
          <div class="flex h-16 items-end gap-1 animate-pulse">
            {#each Array(32) as _, index}
              <div class="flex-1 rounded-t-sm bg-muted/70" style="height: {20 + ((index * 17) % 70)}%"></div>
            {/each}
          </div>
        {:else if error}
          <div class="flex h-16 items-center justify-center gap-2 text-label text-destructive">
            <AlertTriangle class="size-4" />
            {error}
          </div>
        {:else if points.length === 0}
          <div class="flex h-16 items-center justify-center text-label text-muted-foreground">{emptyMessage}</div>
        {:else}
          {#key points}
            <!-- Remount on data changes so a tooltip/highlight left open during a
                 range/filter refresh cannot resolve a stale bucket against the new
                 band scale, which would render the highlight <rect> with x="NaN". -->
            <Chart.Container
              config={chartConfig}
              class="h-16 w-full aspect-auto"
              aria-label={`${title} chart with ${ariaSummary}; ${totalCount} total ${itemLabel}s`}
            >
              <BarChart
                data={points}
                x="time"
                yDomain={[0, maxCount]}
                series={chartSeries}
                seriesLayout="stack"
                bandPadding={0.08}
                axis={false}
                grid={{ yTicks: 3, y: { class: 'stroke-border/60', style: 'stroke-dasharray: 3 3' } }}
                tooltip={chartTooltip}
                props={{ bars: { radius: 2, strokeWidth: 0 } }}
              />
            </Chart.Container>
          {/key}

          <div class="mt-1 flex justify-between text-micro text-muted-foreground">
            <span>{formatBucketTime(points[0]!.time)}</span>
            <span>{formatBucketTime(points[Math.floor(points.length / 2)]!.time)}</span>
            <span>{formatBucketTime(points.at(-1)!.time)}</span>
          </div>
        {/if}
      </div>
    </Collapsible.Content>
  </section>
</Collapsible.Root>
