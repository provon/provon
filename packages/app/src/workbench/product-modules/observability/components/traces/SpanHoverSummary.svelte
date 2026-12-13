<script lang="ts">
  import type { Component } from 'svelte';
  import type { OTelSpan } from '@provon/telemetry-schema';
  import * as HoverCard from '$lib/components/ui/hover-card';
  import { formatMoney } from '$lib/utils/format';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import CircleDashed from '@lucide/svelte/icons/circle-dashed';
  import Clock from '@lucide/svelte/icons/clock';
  import Hash from '@lucide/svelte/icons/hash';
  import CircleDollarSign from '@lucide/svelte/icons/circle-dollar-sign';
  import {
    formatTokenCount,
    spanDuration,
    spanUsageBreakdownRows,
    type SpanUsageInfo,
  } from './span-display';

  interface SpanVisualInfo {
    icon: Component<{ class?: string; 'aria-label'?: string }>;
    iconHref: string | null;
    label: string;
    iconClass: string;
  }

  let {
    span,
    visualInfo,
    usageInfo,
  } = $props<{
    span: OTelSpan;
    visualInfo: SpanVisualInfo;
    usageInfo: SpanUsageInfo;
  }>();

  const usageRows = $derived(spanUsageBreakdownRows(usageInfo));
  const status = $derived.by(() => {
    if (span.status === 'ERROR') {
      return { icon: CircleAlert, label: 'Error', class: 'text-destructive' };
    }
    if (span.status === 'OK') {
      return { icon: CircleCheck, label: 'OK', class: 'text-success' };
    }
    return { icon: CircleDashed, label: 'Unset', class: 'text-muted-foreground' };
  });

  function formatTimestamp(ms: number): string {
    try {
      return new Intl.DateTimeFormat('en-US', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short',
      }).format(new Date(ms));
    } catch {
      return String(ms);
    }
  }

  function formatCost(value: number | null): string {
    return value === null ? '—' : formatMoney(value);
  }
</script>

<HoverCard.Content
  side="left"
  align="start"
  sideOffset={8}
  collisionPadding={12}
  data-span-hover-summary={span.span_id}
  class="z-(--z-shell-overlay) w-[min(24rem,calc(100vw-1.5rem))] rounded-md border-border bg-popover p-0 shadow-lg duration-0 data-open:animate-none data-closed:hidden data-closed:animate-none"
>
  <div class="flex min-w-0 items-start gap-2.5 border-b border-border px-3 py-3">
    <div
      class="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-card {visualInfo.iconHref ? 'dark:border-transparent dark:bg-white' : ''}"
    >
      {#if visualInfo.iconHref}
        <img
          src={visualInfo.iconHref}
          alt=""
          class="size-full object-contain"
          aria-label={visualInfo.label}
        />
      {:else}
        <visualInfo.icon class="size-3.5 {visualInfo.iconClass}" aria-label={visualInfo.label} />
      {/if}
    </div>

    <div class="min-w-0 flex-1">
      <div class="truncate text-subhead font-semibold leading-tight text-foreground">{span.name}</div>
      <div class="mt-1 flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
        <span class="min-w-0 truncate">{visualInfo.label}</span>
      </div>
    </div>

    <span
      class="inline-flex shrink-0 items-center gap-1 text-caption font-medium {status.class}"
      aria-label={`Status: ${status.label}`}
    >
      <status.icon class="size-3.5" />
      {status.label}
    </span>
  </div>

  <section class="px-3 py-3" aria-labelledby={`span-time-${span.span_id}`}>
    <div class="mb-2 flex items-center justify-between gap-3">
      <h3
        id={`span-time-${span.span_id}`}
        class="m-0 inline-flex items-center gap-1.5 text-label font-semibold text-foreground"
      >
        <Clock class="size-3.5 text-muted-foreground" />
        Time
      </h3>
      <span class="font-mono text-caption font-medium tabular-nums text-foreground">
        {spanDuration(span)}
      </span>
    </div>
    <dl class="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption">
      <dt class="text-muted-foreground">Start</dt>
      <dd class="m-0 truncate text-right font-mono tabular-nums text-foreground" title={formatTimestamp(span.start_ms)}>
        {formatTimestamp(span.start_ms)}
      </dd>
      <dt class="text-muted-foreground">End</dt>
      <dd class="m-0 truncate text-right font-mono tabular-nums text-foreground" title={formatTimestamp(span.end_ms)}>
        {formatTimestamp(span.end_ms)}
      </dd>
    </dl>
  </section>

  {#if usageRows.length > 0}
    <section class="border-t border-border px-3 py-3" aria-labelledby={`span-usage-${span.span_id}`}>
      <div class="mb-2 grid grid-cols-[minmax(0,1fr)_3rem_4.75rem_4.75rem] items-center gap-2">
        <h3 id={`span-usage-${span.span_id}`} class="m-0 text-label font-semibold text-foreground">
          Usage
        </h3>
        <span aria-hidden="true"></span>
        <span
          class="inline-flex items-center justify-end gap-1 text-micro font-medium text-muted-foreground"
          title="Tokens"
        >
          <Hash class="size-3" />
          Tokens
        </span>
        <span
          class="inline-flex items-center justify-end gap-1 text-micro font-medium text-muted-foreground"
          title="Cost in USD"
        >
          <CircleDollarSign class="size-3" />
          Cost
        </span>
      </div>

      <div class="space-y-1">
        {#each usageRows as row (row.id)}
          <div
            class="grid grid-cols-[minmax(0,1fr)_3rem_4.75rem_4.75rem] items-center gap-2 text-caption {row.id === 'total' ? 'mt-2 border-t border-border pt-2 font-semibold text-foreground' : row.nested ? 'text-muted-foreground' : 'font-medium text-foreground'}"
          >
            <span class="truncate {row.nested ? 'pl-3' : ''}">{row.label}</span>
            <span class="text-right font-mono tabular-nums text-muted-foreground">
              {row.percentage === null ? '—' : `${row.percentage}%`}
            </span>
            <span class="text-right font-mono tabular-nums">
              {formatTokenCount(row.tokens)}
            </span>
            <span class="text-right font-mono tabular-nums">
              {formatCost(row.costUsd)}
            </span>
          </div>
        {/each}
      </div>
    </section>
  {/if}
</HoverCard.Content>
