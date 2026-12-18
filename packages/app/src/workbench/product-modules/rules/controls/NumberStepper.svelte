<script lang="ts">
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';
  import { cn } from '$lib/utils';
  import { clampWholeNumber, parseWholeNumber } from './number-control';

  /**
   * Compact integer stepper for small bounded counts (repeats, window
   * sizes). The middle field stays directly typeable for exact values;
   * the −/+ buttons move by one within [min, max].
   */
  let {
    value,
    min = 1,
    max = 9999,
    step = 1,
    disabled = false,
    ariaLabel,
    id,
    class: className,
    onLive,
    onCommit,
  }: {
    value: number;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
    ariaLabel: string;
    id?: string;
    class?: string;
    /** Fired on every valid edit so callers can debounce a draft save. */
    onLive?: (value: number) => void;
    /** Fired on discrete completion (button, blur, Enter). */
    onCommit?: (value: number) => void;
  } = $props();

  let text = $state('');
  let focused = $state(false);

  // Seed/sync the field from the prop only while it is not being edited, so
  // typing keeps the caret and external reverts still update the value.
  $effect.pre(() => {
    if (!focused) text = Number.isFinite(value) ? String(value) : '';
  });

  function emit(next: number, commit: boolean): void {
    onLive?.(next);
    if (commit) onCommit?.(next);
  }

  function stepBy(delta: number): void {
    if (disabled) return;
    const current = parseWholeNumber(text) ?? (Number.isFinite(value) ? value : min);
    const next = clampWholeNumber(current + delta * step, min, max);
    text = String(next);
    emit(next, true);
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
      text = Number.isFinite(value) ? String(value) : String(min);
      return;
    }
    const next = clampWholeNumber(parsed, min, max);
    text = String(next);
    emit(next, true);
  }
</script>

<div
  class={cn(
    'inline-flex h-8 items-center rounded-lg border border-input bg-card',
    disabled && 'cursor-not-allowed opacity-50',
    className,
  )}
>
  <button
    type="button"
    class="flex size-7 shrink-0 items-center justify-center rounded-l-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-40"
    aria-label={`Decrease ${ariaLabel}`}
    disabled={disabled || value <= min}
    onclick={() => stepBy(-1)}
  >
    <Minus class="size-3.5" />
  </button>
  <input
    {id}
    type="text"
    inputmode="numeric"
    pattern="[0-9]*"
    aria-label={ariaLabel}
    aria-disabled={disabled}
    disabled={disabled}
    value={text}
    class="h-7 w-11 min-w-0 border-x border-input/60 bg-transparent text-center text-label tabular-nums text-foreground outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
    onfocus={() => (focused = true)}
    oninput={handleInput}
    onblur={() => {
      focused = false;
      commitText();
    }}
    onkeydown={(event) => {
      if (event.key === 'Enter') (event.currentTarget as HTMLInputElement).blur();
    }}
  />
  <button
    type="button"
    class="flex size-7 shrink-0 items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-40"
    aria-label={`Increase ${ariaLabel}`}
    disabled={disabled || value >= max}
    onclick={() => stepBy(1)}
  >
    <Plus class="size-3.5" />
  </button>
</div>
