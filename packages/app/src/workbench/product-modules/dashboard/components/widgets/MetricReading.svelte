<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    value,
    tone = 'default',
    compact = true,
    valueLabel,
    onValueClick,
    support,
  }: {
    value: string;
    tone?: 'default' | 'destructive';
    compact?: boolean;
    valueLabel?: string;
    onValueClick?: () => void;
    support?: Snippet;
  } = $props();
</script>

<!--
  One reading surface for every KPI-shaped widget: value line + a fixed
  support slot. The slot keeps its height even when there is nothing to say,
  so values and support text share the same baseline across a row of cards.
-->
<div class="relative z-10 flex min-h-0 flex-1 flex-col justify-center gap-1.5 text-left">
  {#if onValueClick}
    <button
      type="button"
      class="w-fit rounded-sm bg-transparent p-0 text-left font-mono {compact ? 'text-heading' : 'text-metric'} font-semibold tabular-nums {tone === 'destructive' ? 'text-destructive' : 'text-foreground'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      onclick={onValueClick}
      aria-label={valueLabel}
    >
      {value}
    </button>
  {:else}
    <span class="font-mono {compact ? 'text-heading' : 'text-metric'} font-semibold tabular-nums {tone === 'destructive' ? 'text-destructive' : 'text-foreground'}">
      {value}
    </span>
  {/if}
  <div class="flex h-6 min-w-0 shrink-0 items-center">
    {@render support?.()}
  </div>
</div>
