<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import { cn } from '$lib/utils';
  import type { ParamFieldChoice } from '../guardrail-rules';

  /**
   * Multi-select chip group for closed value sets. Values saved before the
   * option list changed remain visible so they can be removed instead of being
   * silently dropped on the next save.
   */
  let {
    selected,
    choices,
    ariaLabel,
    onChange,
  }: {
    selected: readonly string[];
    choices: readonly ParamFieldChoice[];
    ariaLabel: string;
    onChange: (next: string[]) => void;
  } = $props();

  const extraValues = $derived(
    selected.filter((value) => !choices.some((choice) => choice.value === value)),
  );

  function toggle(value: string): void {
    onChange(
      selected.includes(value) ? selected.filter((entry) => entry !== value) : [...selected, value],
    );
  }
</script>

<div class="flex flex-wrap gap-1.5" role="group" aria-label={ariaLabel}>
  {#each choices as choice (choice.value)}
    {@const on = selected.includes(choice.value)}
    <button
      type="button"
      role="switch"
      aria-checked={on}
      title={choice.description}
      class={cn(
        'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-label transition-colors',
        on
          ? 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15'
          : 'border-border/70 bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground',
      )}
      onclick={() => toggle(choice.value)}
    >
      {#if on}
        <Check class="size-3.5" />
      {/if}
      {choice.label}
    </button>
  {/each}

  {#each extraValues as value (value)}
    <button
      type="button"
      role="switch"
      aria-checked="true"
      title="Saved value that is not in the catalog; select to remove it."
      class="inline-flex h-7 items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2.5 font-mono text-label text-warning transition-colors hover:bg-warning/15"
      onclick={() => toggle(value)}
    >
      <Check class="size-3.5" />
      {value}
    </button>
  {/each}
</div>
