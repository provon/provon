<script lang="ts">
  import type { Component } from 'svelte';
  import ScanEye from '@lucide/svelte/icons/scan-eye';
  import ShieldAlert from '@lucide/svelte/icons/shield-alert';
  import { cn } from '$lib/utils';

  /**
   * Compact per-rule recording destination. `finding` additionally publishes a
   * Finding; `trace` keeps only the request trace. The parent owns the draft
   * and persistence, matching the per-rule save contract.
   */
  let {
    value,
    disabled = false,
    onChange,
  }: {
    value: 'trace' | 'finding';
    disabled?: boolean;
    onChange: (next: 'trace' | 'finding') => void;
  } = $props();

  const options: ReadonlyArray<{
    value: 'trace' | 'finding';
    label: string;
    helper: string;
    Icon: Component;
  }> = [
    {
      value: 'finding',
      label: 'Findings + Traces',
      helper: 'Create a Finding and keep the trace.',
      Icon: ShieldAlert,
    },
    {
      value: 'trace',
      label: 'Traces only',
      helper: 'Keep the trace; no Finding.',
      Icon: ScanEye,
    },
  ];

  const activeHelper = $derived(
    options.find((option) => option.value === value)?.helper ?? options[1]?.helper ?? '',
  );
</script>

<div class="flex flex-col gap-1.5">
  <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Recording destination">
    {#each options as option (option.value)}
      {@const Icon = option.Icon}
      <button
        type="button"
        aria-pressed={value === option.value}
        disabled={disabled}
        title={option.helper}
        class={cn(
          'inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-caption font-medium transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-60',
          value === option.value
            ? 'border-primary/30 bg-primary/10 text-primary'
            : 'border-border/60 bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground',
        )}
        onclick={() => onChange(option.value)}
      >
        <Icon class="size-3.5 shrink-0" aria-hidden="true" />
        {option.label}
      </button>
    {/each}
  </div>
  <p class="text-micro leading-snug text-muted-foreground">{activeHelper}</p>
</div>
