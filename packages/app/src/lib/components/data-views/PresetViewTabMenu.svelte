<script lang="ts">
  import type { Snippet } from 'svelte';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
  import { presetViewTabClass, type PresetView } from './PresetViewTabs.svelte';

  let {
    view,
    active,
    controls,
    tabMenu,
    onSelect,
  }: {
    view: PresetView;
    active: boolean;
    controls?: string;
    tabMenu: Snippet<[PresetView]>;
    onSelect: (id: string) => void;
  } = $props();

  let open = $state(false);

  function selectInactiveTab(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(view.id);
  }

  function preventInactiveTrigger(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  function openContextMenu(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    open = true;
  }
</script>

<DropdownMenu.Root bind:open>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      {#if active}
        <button
          {...props}
          type="button"
          role="tab"
          aria-selected={true}
          aria-controls={controls}
          tabindex={0}
          class={presetViewTabClass(active)}
          oncontextmenu={openContextMenu}
        >
          {#if view.icon}
            {@const ViewIcon = view.icon}
            <ViewIcon class="size-3.5 shrink-0" />
          {/if}
          <span class="truncate">{view.label}</span>
          {#if view.count !== undefined}
            <span class="shrink-0 text-micro font-medium tabular-nums text-muted-foreground">
              {view.count}
            </span>
          {/if}
        </button>
      {:else}
        <button
          {...props}
          type="button"
          role="tab"
          aria-selected={false}
          aria-controls={controls}
          tabindex={-1}
          class={presetViewTabClass(active)}
          onpointerdown={selectInactiveTab}
          onclick={preventInactiveTrigger}
          oncontextmenu={openContextMenu}
        >
          {#if view.icon}
            {@const ViewIcon = view.icon}
            <ViewIcon class="size-3.5 shrink-0" />
          {/if}
          <span class="truncate">{view.label}</span>
          {#if view.count !== undefined}
            <span class="shrink-0 text-micro font-medium tabular-nums text-muted-foreground">
              {view.count}
            </span>
          {/if}
        </button>
      {/if}
    {/snippet}
  </DropdownMenu.Trigger>
  {@render tabMenu(view)}
</DropdownMenu.Root>
