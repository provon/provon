<script lang="ts">
  import Clock from '@lucide/svelte/icons/clock';

  let { ms, label = 'Duration' }: { ms: number | null; label?: string } = $props();

  type DurationTone = 'empty' | 'fast' | 'moderate' | 'slow';

  const TONE_STYLES: Record<DurationTone, string> = {
    empty: 'bg-muted text-muted-foreground',
    fast: 'bg-success-muted text-success-muted-foreground',
    moderate: 'bg-warning/10 text-warning',
    slow: 'bg-destructive/10 text-destructive',
  };
  const MODERATE_DURATION_MS = 5 * 60_000;
  const SLOW_DURATION_MS = 15 * 60_000;

  const tone = $derived(durationTone(ms));
  const displayValue = $derived(formatDurationValue(ms));
  const title = $derived(ms === null ? `${label}: unavailable` : `${label}: ${displayValue}`);
  const style = $derived(TONE_STYLES[tone]);

  function durationTone(value: number | null): DurationTone {
    if (value === null) return 'empty';
    if (value >= SLOW_DURATION_MS) return 'slow';
    if (value >= MODERATE_DURATION_MS) return 'moderate';
    return 'fast';
  }

  function formatDurationValue(value: number | null): string {
    if (value === null) return '-';
    if (value >= 60_000) return `${(value / 60_000).toFixed(2)}min`;
    if (value >= 1_000) return `${(value / 1_000).toFixed(2)}s`;
    return `${value.toFixed(0)}ms`;
  }
</script>

<span
  class="inline-flex w-fit items-center gap-1 rounded-md px-2 py-1 font-mono text-label font-medium tabular-nums {style}"
  {title}
>
  <Clock class="size-3.5 shrink-0" />
  <span>{displayValue}</span>
</span>
