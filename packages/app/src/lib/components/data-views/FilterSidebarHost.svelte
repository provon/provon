<script lang="ts">
  /**
   * Hosts a filter sidebar across every console state (loading / empty / data)
   * and every viewport:
   * - wide viewports (>= lg): an in-flow resizable rail with a right divider;
   * - narrow viewports: a left Sheet that portals out of the list layout.
   *
   * It owns the viewport media query, the rail width and its persistence, and
   * the drag/keyboard collapse gesture. Consumers only provide `open` state and
   * the sidebar content snippet. Keeping this out of EntityDataTable lets
   * ConsoleLayout mount the sidebar even when the table itself is unmounted
   * in an empty state.
   */
  import type { Snippet } from 'svelte';
  import * as Sheet from '$lib/components/ui/sheet';

  const FILTER_SIDEBAR_DEFAULT_WIDTH = 240;
  const FILTER_SIDEBAR_MIN_WIDTH = 168;
  const FILTER_SIDEBAR_MAX_WIDTH = 420;
  const FILTER_SIDEBAR_WIDE_QUERY = '(min-width: 1024px)';

  let {
    open = $bindable(false),
    entityLabel = 'entries',
    children,
  }: {
    open?: boolean;
    /** Used for the Sheet description and the per-entity width storage key. */
    entityLabel?: string;
    children: Snippet;
  } = $props();

  let isWideLayout = $state(false);
  let filterSidebarWidth = $state(FILTER_SIDEBAR_DEFAULT_WIDTH);
  let railRef: HTMLDivElement | null = $state(null);

  $effect(() => {
    const mediaQuery = window.matchMedia(FILTER_SIDEBAR_WIDE_QUERY);
    const updateLayoutMode = () => {
      isWideLayout = mediaQuery.matches;
    };

    updateLayoutMode();
    mediaQuery.addEventListener('change', updateLayoutMode);

    return () => {
      mediaQuery.removeEventListener('change', updateLayoutMode);
    };
  });

  // Restore the persisted rail width once per mount/entity.
  $effect(() => {
    const storageKey = `provon:filters-width:${entityLabel}`;
    const storedWidth = localStorage.getItem(storageKey);
    if (storedWidth !== null) {
      const parsedWidth = Number.parseInt(storedWidth, 10);
      if (Number.isFinite(parsedWidth)) {
        filterSidebarWidth = Math.min(
          Math.max(parsedWidth, FILTER_SIDEBAR_MIN_WIDTH),
          FILTER_SIDEBAR_MAX_WIDTH,
        );
      }
    }
  });

  // Persist width changes for the next console mount.
  $effect(() => {
    localStorage.setItem(`provon:filters-width:${entityLabel}`, String(filterSidebarWidth));
  });

  $effect(() => {
    if (open && filterSidebarWidth < FILTER_SIDEBAR_MIN_WIDTH) {
      filterSidebarWidth = FILTER_SIDEBAR_DEFAULT_WIDTH;
    }
  });

  function startFilterSidebarResize(event: PointerEvent): void {
    if (!railRef || !isWideLayout) return;

    event.preventDefault();

    const frameLeft = railRef.parentElement?.getBoundingClientRect().left ?? 0;
    let latestRawWidth = filterSidebarWidth;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    function updateWidth(clientX: number): void {
      latestRawWidth = clientX - frameLeft;
      filterSidebarWidth = Math.min(
        Math.max(latestRawWidth, FILTER_SIDEBAR_MIN_WIDTH),
        FILTER_SIDEBAR_MAX_WIDTH,
      );
    }

    function handlePointerMove(moveEvent: PointerEvent): void {
      updateWidth(moveEvent.clientX);
    }

    function stopResize(): void {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;

      if (latestRawWidth <= FILTER_SIDEBAR_MIN_WIDTH) {
        open = false;
        filterSidebarWidth = FILTER_SIDEBAR_DEFAULT_WIDTH;
      }
    }

    updateWidth(event.clientX);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopResize);
    window.addEventListener('pointercancel', stopResize);
  }

  function handleFilterResizeKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      const nextWidth = filterSidebarWidth - 16;
      if (nextWidth <= FILTER_SIDEBAR_MIN_WIDTH) {
        open = false;
        filterSidebarWidth = FILTER_SIDEBAR_DEFAULT_WIDTH;
      } else {
        filterSidebarWidth = nextWidth;
      }
    }

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      filterSidebarWidth = Math.min(filterSidebarWidth + 16, FILTER_SIDEBAR_MAX_WIDTH);
    }
  }
</script>

{#if open && isWideLayout}
  <div
    bind:this={railRef}
    class="relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-r border-border bg-background lg:w-[var(--entity-filter-sidebar-width,240px)] lg:min-w-[168px] lg:max-w-[420px]"
    style="--entity-filter-sidebar-width: {filterSidebarWidth}px"
  >
    {@render children()}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <button
      type="button"
      aria-label="Resize filters panel"
      onpointerdown={startFilterSidebarResize}
      onkeydown={handleFilterResizeKey}
      class="absolute inset-y-0 right-0 z-20 hidden w-4 translate-x-1/2 cursor-col-resize touch-none select-none border-0 bg-transparent p-0 transition-all after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] after:-translate-x-1/2 hover:after:bg-sidebar-border active:after:bg-sidebar-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:flex"
    ></button>
  </div>
{/if}

<Sheet.Root open={open && !isWideLayout} onOpenChange={(value) => (open = value)}>
    <Sheet.Content
      side="left"
      class="w-11/12 max-w-sm gap-0 p-0 [&_[data-faceted-filter-sidebar]>div:first-child]:hidden"
    >
      <Sheet.Header class="h-12 shrink-0 justify-center border-b border-border px-3 py-0">
        <Sheet.Title class="text-subhead font-medium">Filters</Sheet.Title>
        <Sheet.Description class="sr-only">Filter the visible {entityLabel}.</Sheet.Description>
      </Sheet.Header>
      <div class="flex min-h-0 flex-1 overflow-hidden flex-col">
        {@render children()}
      </div>
    </Sheet.Content>
  </Sheet.Root>
