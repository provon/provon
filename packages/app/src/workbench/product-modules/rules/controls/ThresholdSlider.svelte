<script lang="ts">
  import { Slider } from '$lib/components/ui/slider';
  import { cn } from '$lib/utils';

  /**
   * Discrete stepped slider for calibrated ratios (similarity threshold,
   * diagnostic confidence). The step keeps the value on meaningful stops and
   * the readout stays exact; end labels communicate direction without jargon.
   * Drag updates live (callers debounce persistence); there is no per-pixel
   * network write.
   */
  let {
    value,
    min = 0,
    max = 100,
    step = 1,
    disabled = false,
    ariaLabel,
    id,
    formatValue,
    lowLabel,
    highLabel,
    class: className,
    onLive,
  }: {
    value: number;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
    ariaLabel: string;
    id?: string;
    formatValue?: (value: number) => string;
    lowLabel?: string;
    highLabel?: string;
    class?: string;
    onLive?: (value: number) => void;
  } = $props();

  const display = $derived(formatValue ? formatValue(value) : String(value));
</script>

<div class={cn('grid gap-1.5', className)}>
  <div class="flex items-center gap-3">
    <Slider
      {id}
      type="multiple"
      value={[value]}
      {min}
      {max}
      {step}
      {disabled}
      aria-label={ariaLabel}
      class="flex-1"
      onValueChange={(next: number[]) => {
        const nextValue = next[0];
        if (typeof nextValue === 'number' && Number.isFinite(nextValue)) onLive?.(nextValue);
      }}
    />
    <span
      class="w-11 shrink-0 text-right font-mono text-label tabular-nums text-foreground"
      aria-hidden="true"
    >
      {display}
    </span>
  </div>
  {#if lowLabel || highLabel}
    <div class="flex items-center justify-between gap-2 text-micro text-muted-foreground">
      <span>{lowLabel}</span>
      <span>{highLabel}</span>
    </div>
  {/if}
</div>
