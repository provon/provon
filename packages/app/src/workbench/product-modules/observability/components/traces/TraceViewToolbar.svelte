<script lang="ts">
  import type { Component } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { Kbd } from '$lib/components/ui/kbd';
  import { Segmented } from '$lib/components/ui/segmented';
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import Search from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import ChevronsDownUp from '@lucide/svelte/icons/chevrons-down-up';
  import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
  import Clock from '@lucide/svelte/icons/clock';

  /**
   * Toolbar for the trace detail left pane: the Trajectory|Tree switch, a
   * two-state search (icon ↔ expanded input), expand/metrics actions, and — on
   * the drawer presentation — adjacent-trace navigation plus a permalink to the
   * full page. All state stays controlled by the composition view; this
   * component is presentational.
   */
  let {
    view,
    onViewChange = null,
    searchQuery = $bindable(''),
    searchActive = $bindable(false),
    allCollapsed,
    toggleAllDisabled = false,
    toggleAllLabel,
    onToggleAll,
    metricsOn,
    metricsLabel,
    onToggleMetrics,
    presentation,
    canNavigatePreviousTrace = false,
    canNavigateNextTrace = false,
    onPreviousTrace = null,
    onNextTrace = null,
    detailHref = null,
  }: {
    view: 'tree' | 'trajectory';
    onViewChange?: ((view: 'tree' | 'trajectory') => void) | null;
    searchQuery?: string;
    searchActive?: boolean;
    allCollapsed: boolean;
    toggleAllDisabled?: boolean;
    toggleAllLabel: string;
    onToggleAll: () => void;
    metricsOn: boolean;
    metricsLabel: string;
    onToggleMetrics: () => void;
    presentation: 'page' | 'drawer';
    canNavigatePreviousTrace?: boolean;
    canNavigateNextTrace?: boolean;
    onPreviousTrace?: (() => void) | null;
    onNextTrace?: (() => void) | null;
    detailHref?: string | null;
  } = $props();

  const viewOptions = [
    {
      value: 'trajectory' as const,
      label: 'Trajectory',
      description: 'Read conversation turns and steps in order.',
    },
    { value: 'tree' as const, label: 'Tree', description: 'Browse spans as a hierarchy.' },
  ];

  type IconButtonConfig = {
    Icon: Component;
    label: string;
    kbd?: string;
    disabled?: boolean;
    pressed?: boolean;
    iconClass?: string;
    onclick?: () => void;
  };
</script>

{#snippet viewToggle()}
  <Segmented
    class="trace-view-toggle shrink-0 p-0.5 [&_[role=radio]]:px-2.5 [&_[role=radio]]:py-0.5"
    value={view}
    options={viewOptions}
    ariaLabel="Session view"
    onValueChange={(value) => onViewChange?.(value)}
  />
{/snippet}

{#snippet iconButton({ Icon, label, kbd, disabled = false, pressed = false, iconClass = 'size-3.5', onclick }: IconButtonConfig)}
  <Tooltip.Root>
    <Tooltip.Trigger>
      {#snippet child({ props: triggerProps })}
        <Button
          {...triggerProps}
          variant="ghost"
          size="icon"
          class="size-7 {pressed ? 'bg-muted text-foreground' : ''}"
          {disabled}
          onclick={() => onclick?.()}
          aria-label={label}
          aria-pressed={pressed || undefined}
        >
          <Icon class={iconClass} />
        </Button>
      {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content side="bottom" class="z-50 flex items-center gap-1.5">
      <span>{label}</span>
      {#if kbd}<Kbd>{kbd}</Kbd>{/if}
    </Tooltip.Content>
  </Tooltip.Root>
{/snippet}

<div class="trace-view-toolbar {searchActive ? 'trace-view-toolbar-searching' : ''} h-11 min-w-0 shrink-0 border-b border-border px-2">
  <div class="trace-view-toolbar-layout flex h-full min-w-0 items-center gap-1">
    {@render viewToggle()}

    {#if searchActive}
    <div class="flex min-w-0 flex-1 items-center gap-1">
      {@render iconButton({
        Icon: ArrowLeft,
        label: 'Exit search',
        kbd: 'Esc',
        iconClass: 'size-4',
        onclick: () => (searchActive = false),
      })}
      <SearchInput
        bind:value={searchQuery}
        placeholder="Search spans..."
        autofocus={true}
        containerClass="h-7 min-w-0 flex-1 bg-background"
        inputClass="pr-1 [&::-webkit-search-cancel-button]:appearance-none"
        data-trace-search-input
      >
        {#snippet trailing()}
          {#if searchQuery}
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="ghost"
                    size="icon"
                    class="size-6 shrink-0 rounded-sm text-muted-foreground"
                    onclick={() => (searchQuery = '')}
                    aria-label="Clear search"
                  >
                    <X class="size-3.5" />
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Content side="bottom" class="z-50">Clear search</Tooltip.Content>
            </Tooltip.Root>
          {/if}
        {/snippet}
      </SearchInput>
    </div>
  {:else}
    <div class="trace-tools flex shrink-0 items-center gap-1" aria-label="Session tools">
      {@render iconButton({
        Icon: Search,
        label: 'Search',
        kbd: '/',
        onclick: () => (searchActive = true),
      })}
      <span class="trace-toolbar-collapse">
        {@render iconButton({
          Icon: allCollapsed ? ChevronsUpDown : ChevronsDownUp,
          label: toggleAllLabel,
          kbd: 'C',
          disabled: toggleAllDisabled,
          onclick: onToggleAll,
        })}
      </span>
      <span class="trace-toolbar-metrics">
        {@render iconButton({
          Icon: Clock,
          label: metricsLabel,
          kbd: 'M',
          pressed: metricsOn,
          onclick: onToggleMetrics,
        })}
      </span>
    </div>

    {#if presentation === 'drawer'}
      <div class="trace-navigation ml-auto flex shrink-0 items-center gap-1" aria-label="Session navigation">
        {#if onPreviousTrace}
          <span class="trace-toolbar-adjacent-navigation">
            {@render iconButton({
              Icon: ArrowUp,
              label: 'Previous session',
              kbd: 'K',
              iconClass: 'size-4',
              disabled: !canNavigatePreviousTrace,
              onclick: () => onPreviousTrace?.(),
            })}
          </span>
        {/if}
        {#if onNextTrace}
          <span class="trace-toolbar-adjacent-navigation">
            {@render iconButton({
              Icon: ArrowDown,
              label: 'Next session',
              kbd: 'J',
              iconClass: 'size-4',
              disabled: !canNavigateNextTrace,
              onclick: () => onNextTrace?.(),
            })}
          </span>
        {/if}
        {#if detailHref}
          <span class="trace-toolbar-detail-link">
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button {...props} variant="ghost" size="icon" class="size-7" href={detailHref} aria-label="Open session page">
                    <Maximize2 class="size-4" />
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Content side="bottom" class="z-50 flex items-center gap-1.5">
                <span>Open session page</span>
                <Kbd>E</Kbd>
              </Tooltip.Content>
            </Tooltip.Root>
          </span>
        {/if}
      </div>
    {/if}
  {/if}
  </div>
</div>

<style>
  .trace-view-toolbar {
    container-type: inline-size;
  }

  .trace-view-toolbar-layout {
    min-height: 2rem;
  }

  @container (max-width: 23rem) {
    .trace-toolbar-adjacent-navigation {
      display: none;
    }
  }

  @container (max-width: 15rem) {
    .trace-toolbar-detail-link {
      display: none;
    }
  }

  @container (max-width: 14.5rem) {
    .trace-toolbar-metrics {
      display: none;
    }
  }

  @container (max-width: 12.5rem) {
    .trace-toolbar-collapse {
      display: none;
    }
  }

  @container (max-width: 19rem) {
    .trace-view-toolbar-searching :global(.trace-view-toggle),
    .trace-view-toolbar-searching .trace-navigation {
      display: none;
    }
  }
</style>