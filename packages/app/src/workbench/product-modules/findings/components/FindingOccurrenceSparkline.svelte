<script lang="ts">
  import type { FindingConversationOccurrence } from '@provon/diagnostics/findings/occurrences';
  import { bucketFindingDetectionCounts, buildSparklinePath } from './finding-detection-sparkline';

  let {
    occurrences,
    startMs,
    endMs,
  }: {
    occurrences: readonly FindingConversationOccurrence[];
    startMs: number;
    endMs: number;
  } = $props();

  const WIDTH = 72;
  const HEIGHT = 24;
  const BUCKETS = 12;
  const points = $derived(bucketFindingDetectionCounts(occurrences, startMs, endMs, BUCKETS));
  const path = $derived(buildSparklinePath(points, WIDTH, HEIGHT));
  const total = $derived(points.reduce((sum, value) => sum + value, 0));
  const peak = $derived(Math.max(0, ...points));
</script>

<div
  class="flex h-6 w-full max-w-[4.5rem] items-center overflow-hidden"
  role="img"
  aria-label={`${total} detection${total === 1 ? '' : 's'} in the selected time range; peak ${peak} per interval`}
  title={`${total} detection${total === 1 ? '' : 's'} in the selected time range`}
>
  {#if total === 0}
    <span class="h-px w-full bg-border"></span>
  {:else}
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} class="h-6 w-full overflow-visible" aria-hidden="true">
      <path
        d={path}
        fill="none"
        class="stroke-primary"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  {/if}
</div>
