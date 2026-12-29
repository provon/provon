<script lang="ts">
  import type { Component } from 'svelte';
  import Power from '@lucide/svelte/icons/power';
  import Eye from '@lucide/svelte/icons/eye';
  import Ban from '@lucide/svelte/icons/ban';
  import Eraser from '@lucide/svelte/icons/eraser';
  import Wrench from '@lucide/svelte/icons/wrench';
  import ScanSearch from '@lucide/svelte/icons/scan-search';
  import Brain from '@lucide/svelte/icons/brain';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Check from '@lucide/svelte/icons/check';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { cn } from '$lib/utils';
  import type { RuleStatus, RuleStatusKey, RuleStatusTone } from './rule-status';

  export interface RuleStatusOption {
    value: string;
    label: string;
    description?: string;
  }

  let {
    status,
    icon: iconOverride,
    options,
    value,
    onSelect,
    class: className,
  }: {
    status: RuleStatus;
    icon?: Component;
    /** When provided, the pill becomes an action picker. */
    options?: readonly RuleStatusOption[];
    /** Current option value used for the check mark. */
    value?: string;
    onSelect?: (value: string) => void;
    class?: string;
  } = $props();

  const TONE_CLASSES: Record<RuleStatusTone, string> = {
    muted: 'border-border bg-muted text-muted-foreground',
    info: 'border-info/25 bg-info/10 text-info',
    destructive: 'border-destructive/25 bg-destructive/10 text-destructive',
    warning: 'border-warning/25 bg-warning/10 text-warning',
    primary: 'border-primary/25 bg-primary/10 text-primary',
  };

  const KEY_ICONS: Record<RuleStatusKey, Component> = {
    off: Power,
    log: Eye,
    block: Ban,
    transform: Eraser,
    checking: ScanSearch,
    learning: Brain,
  };

  const Icon = $derived(iconOverride ?? (status.key === 'transform' && status.label === 'Limit' ? Wrench : KEY_ICONS[status.key]));

  const pillClass = $derived(
    cn(
      'inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-micro font-medium leading-4',
      TONE_CLASSES[status.tone],
      options &&
        'cursor-pointer outline-none transition-colors hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring/30',
      className,
    ),
  );
</script>

{#if options && options.length > 0 && onSelect}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <button
          {...props}
          type="button"
          class={pillClass}
          aria-label={`${status.label} action; change rule action`}
        >
          <Icon class="size-3 shrink-0" />
          <span>{status.label}</span>
          <ChevronDown class="size-3 shrink-0 opacity-70" />
        </button>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end" class="z-(--z-popover) w-60">
      {#each options as option (option.value)}
        <DropdownMenu.Item
          class="cursor-pointer items-start gap-2 py-1.5"
          onSelect={() => onSelect(option.value)}
        >
          <Check class={cn('mt-0.5 size-3.5 shrink-0', value === option.value ? 'opacity-100' : 'opacity-0')} />
          <span class="flex min-w-0 flex-col">
            <span class="text-label font-medium">{option.label}</span>
            {#if option.description}
              <span class="text-caption text-muted-foreground">{option.description}</span>
            {/if}
          </span>
        </DropdownMenu.Item>
      {/each}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{:else}
  <Tooltip.Provider delayDuration={200}>
    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <span {...props} class={pillClass} aria-label={status.hint}>
            <Icon class="size-3 shrink-0" />
            <span>{status.label}</span>
          </span>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="bottom" sideOffset={6} class="z-(--z-popover) max-w-64 text-caption">
        {status.hint}
      </Tooltip.Content>
    </Tooltip.Root>
  </Tooltip.Provider>
{/if}
