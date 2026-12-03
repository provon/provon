<script lang="ts">
  import Timer from '@lucide/svelte/icons/timer';
  import Zap from '@lucide/svelte/icons/zap';
  import {
    durationDelta,
    formatDuration,
    outputRate,
    type RunMetrics,
  } from '../client/run-metrics';

  let {
    metrics = null,
    persistedDurationMs = null,
    fastestDurationMs = null,
  }: {
    /** Live client-measured metrics while streaming or after a run. */
    metrics?: RunMetrics | null;
    /** Duration persisted on the last result, shown before live metrics exist. */
    persistedDurationMs?: number | null;
    /** Duration of the fastest column, for the relative "+1.2s" annotation. */
    fastestDurationMs?: number | null;
  } = $props();

  // Live metrics while streaming, persisted metrics once the run has settled.
  const effectiveDurationMs = $derived(metrics?.durationMs ?? persistedDurationMs ?? null);
  const ttftMs = $derived(metrics?.ttftMs ?? null);
  const rate = $derived(metrics ? outputRate(metrics) : null);
  const slowerByMs = $derived(metrics ? durationDelta(metrics, fastestDurationMs) : null);
  const isFastest = $derived(
    effectiveDurationMs !== null &&
      fastestDurationMs !== null &&
      effectiveDurationMs === fastestDurationMs,
  );
  const hasMetrics = $derived(effectiveDurationMs !== null || ttftMs !== null);
</script>

{#if hasMetrics}
  <div
    class="flex items-center gap-2.5 bg-muted/30 px-3 py-1 font-mono text-micro tabular-nums text-muted-foreground"
  >
    {#if ttftMs !== null}
      <span class="flex items-center gap-1" title="Time to first token">
        <Zap class="size-2.5" />
        {formatDuration(ttftMs)}
      </span>
    {/if}
    {#if effectiveDurationMs !== null}
      <span class="flex items-center gap-1" title="Total duration">
        <Timer class="size-2.5" />
        {formatDuration(effectiveDurationMs)}
      </span>
    {/if}
    {#if rate !== null}
      <span title="Output rate">{Math.round(rate)} ch/s</span>
    {/if}
    <span class="ml-auto">
      {#if isFastest}
        <span class="text-success-muted-foreground">fastest</span>
      {:else if slowerByMs !== null}
        +{formatDuration(slowerByMs)}
      {/if}
    </span>
  </div>
{/if}
