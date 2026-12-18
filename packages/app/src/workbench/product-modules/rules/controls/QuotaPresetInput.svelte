<script lang="ts">
  import { Input } from '$lib/components/ui/input';
  import { cn } from '$lib/utils';
  import {
    clampWholeNumber,
    parseWholeNumber,
    type NumberPreset,
  } from './number-control';

  /**
   * Large-quota editor (token / message / character limits): common tiers are
   * one-click chips, while the compact field accepts any exact value. A value
   * outside the presets simply leaves every chip unselected and stays in the
   * field as the custom value.
   */
  let {
    value,
    presets,
    suffix,
    min = 1,
    max = Number.MAX_SAFE_INTEGER,
    disabled = false,
    ariaLabel,
    id,
    class: className,
    onLive,
    onCommit,
  }: {
    value: number;
    presets: readonly NumberPreset[];
    suffix?: string;
    min?: number;
    max?: number;
    disabled?: boolean;
    ariaLabel: string;
    id?: string;
    class?: string;
    onLive?: (value: number) => void;
    onCommit?: (value: number) => void;
  } = $props();

  let text = $state('');
  let focused = $state(false);

  // Seed/sync the field from the prop only while it is not being edited, so
  // typing keeps the caret and external reverts still update the value.
  $effect.pre(() => {
    if (!focused) text = Number.isFinite(value) ? String(value) : '';
  });

  function isActive(presetValue: number): boolean {
    return value === presetValue;
  }

  function selectPreset(preset: NumberPreset): void {
    if (disabled) return;
    text = String(preset.value);
    onLive?.(preset.value);
    onCommit?.(preset.value);
  }

  function handleInput(event: Event): void {
    const raw = (event.currentTarget as HTMLInputElement).value;
    text = raw;
    const parsed = parseWholeNumber(raw);
    if (parsed !== null && parsed >= min && parsed <= max) onLive?.(parsed);
  }

  function commitText(): void {
    const parsed = parseWholeNumber(text);
    if (parsed === null) {
      text = Number.isFinite(value) ? String(value) : '';
      return;
    }
    const next = clampWholeNumber(parsed, min, max);
    text = String(next);
    onLive?.(next);
    onCommit?.(next);
  }
</script>

<div class={cn('grid gap-1.5', className)}>
  <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label={`${ariaLabel} presets`}>
    {#each presets as preset (preset.value)}
      <button
        type="button"
        aria-pressed={isActive(preset.value)}
        title={preset.description}
        disabled={disabled}
        onclick={() => selectPreset(preset)}
        class={cn(
          'inline-flex h-7 items-center rounded-full border px-2.5 text-label transition-colors disabled:cursor-not-allowed disabled:opacity-50',
          isActive(preset.value)
            ? 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15'
            : 'border-border/70 bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground',
        )}
      >
        {preset.label}
      </button>
    {/each}
  </div>
  <div class="flex items-center gap-1.5">
    <Input
      {id}
      type="number"
      inputmode="numeric"
      min={min}
      max={max}
      aria-label={ariaLabel}
      disabled={disabled}
      value={text}
      onfocus={() => (focused = true)}
      oninput={handleInput}
      onblur={() => {
        focused = false;
        commitText();
      }}
      onkeydown={(event) => {
        if (event.key === 'Enter') (event.currentTarget as HTMLInputElement).blur();
      }}
      class="h-8 w-28 text-label tabular-nums shadow-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
    />
    {#if suffix}
      <span class="text-caption text-muted-foreground">{suffix}</span>
    {/if}
  </div>
</div>
