<script lang="ts" module>
  import type { Component } from 'svelte';

  type IconComponent = Component<{ class?: string }>;

  /**
   * One preset view: a named, built-in filter combination.
   *
   * A preset view is not a parallel concept to filtering — it *is* a filter
   * combination that the product locks on the user's behalf. Selecting a view
   * replaces the locked dimension of the current query; every other dimension
   * stays under the user's control in the filter sidebar. This mirrors how
   * Linear ("a view is a saved filter"), Sentry (Issue Views) and GitHub
   * (`is:open` behind the Open/Closed tabs) model the same interaction.
   *
   * `lockedFilterLabel` is the user-facing description of what this view locks
   * (e.g. `status: active · unreviewed`). Consumers surface it inside the filter
   * sidebar so the locked dimension is explained where filters actually live,
   * rather than being mirrored in a second row of chips on the page.
   */
  export interface PresetView {
    /** Stable identifier, typically also the URL scope value. */
    id: string;
    label: string;
    /** Server-provided count for this view; omit when counts are unavailable. */
    count?: number;
    /** What this view locks, phrased for the filter sidebar. `null` means it locks nothing. */
    lockedFilterLabel?: string | null;
    icon?: IconComponent;
  }

  /**
   * Pill tab styling shared by the plain tablist and the tab-with-menu
   * variant. Only the selected view carries a soft ink wash; the tablist and
   * unselected views stay flat, so the row reads as one calm control instead
   * of a boxed segmented widget.
   */
  export function presetViewTabClass(active: boolean): string {
    return `inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-0 text-label font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 ${
      active
        ? 'bg-foreground/5 text-foreground'
        : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground'
    }`;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import PresetViewTabMenu from './PresetViewTabMenu.svelte';

  let {
    views,
    selectedId,
    onSelect,
    label = 'Preset views',
    controls,
    tabMenu,
  }: {
    views: PresetView[];
    selectedId: string;
    onSelect: (id: string) => void;
    /** Accessible name for the tablist. */
    label?: string;
    /** `aria-controls` target id of the panel these tabs drive. */
    controls?: string;
    /**
     * Optional per-view context menu, anchored to its tab. When provided,
     * clicking the already-selected tab or right-clicking any tab opens this
     * menu; clicking an unselected tab still switches views, browser-tab
     * style. The snippet is expected to render a `DropdownMenu.Content`.
     */
    tabMenu?: Snippet<[PresetView]>;
  } = $props();

  let tablistRef = $state<HTMLDivElement | null>(null);

  // Roving focus: a tablist answers to Home/End and the arrow keys, and moving
  // the focus is what activates the tab (automatic activation), which is the
  // expected behaviour when switching views is cheap and non-destructive.
  function handleKeydown(event: KeyboardEvent): void {
    const currentIndex = views.findIndex((view) => view.id === selectedId);
    if (currentIndex < 0) return;

    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % views.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + views.length) % views.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = views.length - 1;
    if (nextIndex === null) return;

    event.preventDefault();
    const next = views[nextIndex];
    if (!next || next.id === selectedId) return;
    onSelect(next.id);
    // The tab list re-renders with a new selected tab; move focus to it so
    // keyboard navigation continues from where the user actually is.
    requestAnimationFrame(() => {
      tablistRef?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    });
  }
</script>

<!--
  Pill-shaped view tabs: only the selected view receives a soft ink wash; the
  tab list itself and every unselected view stay transparent.
-->
<div
  bind:this={tablistRef}
  role="tablist"
  aria-label={label}
  tabindex="-1"
  class="inline-flex min-w-0 shrink-0 items-stretch gap-1"
  onkeydown={handleKeydown}
>
  {#each views as view (view.id)}
    {@const active = view.id === selectedId}
    {#if tabMenu}
      <PresetViewTabMenu {view} {active} {controls} {tabMenu} {onSelect} />
    {:else}
      <button
        type="button"
        role="tab"
        aria-selected={active}
        aria-controls={controls}
        tabindex={active ? 0 : -1}
        class={presetViewTabClass(active)}
        onclick={() => onSelect(view.id)}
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
  {/each}
</div>
