<script lang="ts" module>
  /**
   * Lifecycle state of a list console. `empty` covers both the plain empty
   * state and request errors: callers decide which EmptyState variant to render.
   */
  export type ConsoleViewState = 'loading' | 'empty' | 'data';
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import TableConsoleSkeleton from './TableConsoleSkeleton.svelte';
  import FilterSidebarHost from './FilterSidebarHost.svelte';

  let {
    state,
    hasSidebar = false,
    skeletonRows = 8,
    skeletonCols = 4,
    empty,
    children,
    sidebar,
    sidebarOpen = $bindable(false),
    sidebarEntityLabel = 'entries',
    framed = true,
  }: {
    state: ConsoleViewState;
    /** Mirrors TableConsoleSkeleton: reserves a filter-sidebar column while loading. */
    hasSidebar?: boolean;
    skeletonRows?: number;
    skeletonCols?: number;
    /** Content for the empty/error state, typically a self-contained <EmptyState>. */
    empty: Snippet;
    /** Content for the data state, typically <EntityDataTable>. */
    children: Snippet;
    /**
     * Filter sidebar content. When provided, the sidebar becomes console chrome:
     * it is mounted once inside the shared frame across loading/empty/data, so
     * toggling filters keeps working on a list with no rows.
     */
    sidebar?: Snippet;
    /** Whether the filter sidebar/Sheet is open. */
    sidebarOpen?: boolean;
    /** Storage key / accessibility label namespace for the sidebar host. */
    sidebarEntityLabel?: string;
    /** Whether the console draws its own bordered card frame (false when embedded in an existing card). */
    framed?: boolean;
  } = $props();

  // Frame invariant: the bordered frame belongs to the data view. When a
  // sidebar is configured the frame wraps both the rail and the state content,
  // and an embedded EmptyState renders without its own card chrome. Without a
  // sidebar, EmptyState stays its own bordered card exactly as before.
</script>

{#if sidebar}
  <div
    class="flex min-h-0 flex-1 flex-col overflow-hidden {framed
      ? 'rounded-lg border border-border bg-card'
      : ''} lg:flex-row"
  >
    <FilterSidebarHost bind:open={sidebarOpen} entityLabel={sidebarEntityLabel}>
      {@render sidebar()}
    </FilterSidebarHost>
    <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {#if state === 'loading'}
        <TableConsoleSkeleton hasSidebar={false} rows={skeletonRows} cols={skeletonCols} />
      {:else if state === 'empty'}
        <div class="console-empty-host flex min-h-0 flex-1 flex-col overflow-auto bg-muted/30 p-4 sm:p-6 lg:p-8">
          {@render empty()}
        </div>
      {:else}
        {@render children()}
      {/if}
    </div>
  </div>
{:else}
  {#if state === 'loading'}
    <div class="min-h-0 flex-1 overflow-hidden {framed ? 'rounded-lg border border-border bg-card' : ''}">
      <TableConsoleSkeleton hasSidebar={hasSidebar} rows={skeletonRows} cols={skeletonCols} />
    </div>
  {:else if state === 'empty'}
    <div class="min-h-0 flex-1">
      {@render empty()}
    </div>
  {:else}
    <div class="min-h-0 flex-1 overflow-hidden {framed ? 'rounded-lg border border-border bg-card' : ''}">
      {@render children()}
    </div>
  {/if}
{/if}

<style>
  /* EmptyState is a bordered card when standalone; embedded in the console
     frame it fills the view instead of drawing a second border. */
  .console-empty-host :global([data-slot='empty']) {
    border-style: none;
    background: transparent;
    min-height: 0;
  }
</style>
