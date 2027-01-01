<script lang="ts">
  import { Slider } from 'bits-ui';
  import type { ChartPadding } from '../cartesian-chart-layout';

  let {
    points,
    padding,
    value,
    formatDate,
    onChange,
  }: {
    points: { time: number; total: number }[];
    padding: ChartPadding;
    value: [number, number];
    formatDate: (time: number) => string;
    onChange: (value: number[]) => void;
  } = $props();

  const last = $derived(points.length - 1);
  const peak = $derived(points.reduce((max, point) => Math.max(max, point.total), 0));
  const area = $derived(
    peak > 0
      ? `0,100 ${points.map(({ total }, index) => `${index},${100 - (total / peak) * 94}`).join(' ')} ${last},100`
      : '',
  );
</script>

<div
  class="pt-1"
  style:margin-left={`${padding.left}px`}
  style:margin-right={`${padding.right}px`}
  data-chart-range-navigator=""
>
  <Slider.Root
    type="multiple"
    min={0}
    max={last}
    step={1}
    thumbPositioning="exact"
    {value}
    onValueChange={onChange}
    class="relative flex h-6 w-full touch-none select-none items-center"
  >
    {#snippet children({ thumbItems })}
      <span class="relative block h-3.5 w-full overflow-hidden rounded-sm border border-border/60 bg-muted/60">
        {#if area}
          <svg class="pointer-events-none absolute inset-0 size-full"
            viewBox={`0 0 ${last} 100`} preserveAspectRatio="none" aria-hidden="true">
            <polygon points={area} class="fill-chart-1/20" />
          </svg>
        {/if}
        <Slider.Range class="inset-y-0 bg-chart-1/10" />
      </span>
      {#each thumbItems as thumb (thumb.index)}
        <Slider.Thumb
          index={thumb.index}
          aria-label={thumb.index === 0 ? 'Start of visible chart range' : 'End of visible chart range'}
          aria-valuetext={points[thumb.value] ? formatDate(points[thumb.value]!.time) : undefined}
          class="z-10 flex h-5 w-3 cursor-ew-resize items-center justify-center gap-0.5 rounded-sm border border-border bg-card shadow-sm transition-colors hover:border-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span class="h-2 w-px rounded-full bg-muted-foreground/65" aria-hidden="true"></span>
          <span class="h-2 w-px rounded-full bg-muted-foreground/65" aria-hidden="true"></span>
        </Slider.Thumb>
      {/each}
    {/snippet}
  </Slider.Root>
</div>
