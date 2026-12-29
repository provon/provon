<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import ColumnsMenu from '../data-views/ColumnsMenu.svelte';
  import RowHeightMenu from '../data-views/RowHeightMenu.svelte';
  import { rowHeightOptions } from '../data-views/row-height-options';
  import type { RowHeight } from '../data-views/types';
  import ToolbarChip from './ToolbarChip.svelte';
  import Search from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';
  import Filter from '@lucide/svelte/icons/filter';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';

  /** Minimal column shape the toolbar needs; structurally matches ColumnSpec. */
  type ToolbarColumn = { id: string; label: string; defaultVisible?: boolean };

  /**
   * Shared borderless toolbar for project-scoped consoles (Traces, Findings,
   * and the Dashboard). It owns the toolbar chrome and the
   * standard query controls so the consoles can never drift apart:
   *
   *   leading  |  actionsStart · search · filters · columns · row-height · actions · refresh   primary
   *
   * Design invariants:
   * - The toolbar is borderless chrome; the bordered frame belongs to the data
 *   view below (`ConsoleLayout`), never to the header.
   * - Search expands inline from an icon button and collapses back to it.
   *   Collapsing clears the term, because a hidden query silently filtering the
   *   list is the classic "why is my list empty" trap. Consoles without query
   *   text (the Dashboard) pass `showSearch={false}`.
   * - Filters, columns and row height are ghost icon buttons; the filter button
   *   is the one control that keeps its own trigger at every width because its
   *   badge reports a collapsed sidebar.
   * - The toolbar is a SINGLE ROW at every width: it never stacks or wraps.
   *   The leading cluster flexes to absorb the space shortage, and anything
   *   inside it that can overflow (view tabs, segmented button groups) must be
   *   wrapped in `ToolbarScrollTrack` so it scrolls horizontally. Fixed
   *   controls that must never scroll (e.g. the time-range select) live in
   *   `actionsStart`, pinned at the front of the right cluster. The right-side
   *   controls are always `shrink-0`.
   * - Below `lg`, purely operational actions (refresh, row height and any
   *   `menuItems`) fold into one overflow menu; rich popovers keep their own
   *   triggers via `narrowActions` and the built-in columns menu, and the
   *   primary CTA collapses to an icon.
   *
   * Page-specific content is injected through snippets rather than flags:
   * - `leading`:   left cluster, typically a `ToolbarScrollTrack` of
   *   `PresetViewTabs`. The overflow-prone group goes inside the track so it
   *   scrolls instead of wrapping.
   * - `actionsStart`: fixed controls pinned at the front of the right action
   *   cluster, before search (e.g. the time-range select). It never scrolls,
   *   so do not put overflow-prone groups here. Like `leading`, it yields to
   *   the expanded search field below `lg` but stays visible on wide screens.
   * - `actions`:   wide-only domain icon actions rendered before refresh.
   * - `narrowActions`: rich triggers (popovers) that must persist on narrow.
   * - `menuItems`: domain items for the narrow overflow menu.
   * - `primary`:   right-most primary action (usually `PrimaryAction`).
   * - `secondary`: optional second row, e.g. workflow/issue queue cards.
   * - `searchTrailing`: extra control inside the expanded search field.
   * - `filterTrigger`: fully custom filter control (e.g. a popover trigger).
   */
  let {
    // Search
    showSearch = true,
    searchValue = $bindable(''),
    searchPlaceholder = 'Search...',
    searchAriaLabel = 'Search',
    initialSearchOpen = false,
    searchTrailing,
    searchSubmit = undefined as (() => void) | undefined,
    // Filters
    filtersOpen = $bindable(false),
    activeFilterCount = 0,
    showFiltersToggle = true,
    filterTrigger,
    filtersToggleLabel = 'Filters',
    // Columns
    columns = undefined as ToolbarColumn[] | undefined,
    visibleColumnIds = $bindable<string[]>([]),
    columnOrderIds = $bindable<string[]>([]),
    onResetColumns = undefined as (() => void) | undefined,
    // Row height
    rowHeight = $bindable<RowHeight | undefined>(undefined),
    // Refresh
    onRefresh = undefined as (() => void) | undefined,
    refreshing = false,
    refreshAriaLabel = 'Refresh',
    refreshLabel = 'Refresh',
    /** Short visible chip label; the longer `refreshLabel` names the menu item/tooltip. */
    refreshText = 'Refresh',
    /** Shows a busy dot on the narrow overflow trigger (e.g. a background run). */
    overflowBusy = false,
    /** Set false when this page has no narrow overflow entries at all. */
    showOverflowMenu = true,
    /** Wide-only hairline before the secondary action group (columns/actions/refresh). */
    showActionsSeparator = true,
    /** Desktop window chrome: centre this toolbar on the shared top band. */
    windowChromeRow = false,
    // Snippets
    leading,
    actionsStart,
    actions,
    narrowActions,
    menuItems,
    primary,
    secondary,
  }: {
    /** Set false for consoles without query text, e.g. the Dashboard. */
    showSearch?: boolean;
    searchValue?: string;
    searchPlaceholder?: string;
    searchAriaLabel?: string;
    /** Opens the search field on mount, e.g. when the URL already carries a query. */
    initialSearchOpen?: boolean;
    searchTrailing?: Snippet;
    /** Optional explicit submit hook for server-backed searches. */
    searchSubmit?: () => void;
    filtersOpen?: boolean;
    activeFilterCount?: number;
    /** Set false for consoles whose filter lives entirely elsewhere. */
    showFiltersToggle?: boolean;
    /** Custom filter trigger, replacing the built-in sidebar toggle (e.g. a popover). */
    filterTrigger?: Snippet;
    filtersToggleLabel?: string;
    columns?: ToolbarColumn[];
    visibleColumnIds?: string[];
    columnOrderIds?: string[];
    onResetColumns?: () => void;
    /** Pass a bindable value to show the row-height control; omit to hide it. */
    rowHeight?: RowHeight;
    onRefresh?: () => void;
    refreshing?: boolean;
    refreshAriaLabel?: string;
    refreshLabel?: string;
    refreshText?: string;
    overflowBusy?: boolean;
    showOverflowMenu?: boolean;
    /** Hide the wide-only hairline separating query controls from secondary actions. */
    showActionsSeparator?: boolean;
    /** Mark this toolbar as the page's desktop chrome row (top-level pages only). */
    windowChromeRow?: boolean;
    leading?: Snippet;
    actionsStart?: Snippet;
    actions?: Snippet;
    narrowActions?: Snippet;
    menuItems?: Snippet;
    primary?: Snippet;
    secondary?: Snippet;
  } = $props();

  // svelte-ignore state_referenced_locally - initialSearchOpen only seeds the open state on mount.
  let searchOpen = $state(initialSearchOpen);
  let searchInputRef = $state<HTMLInputElement | null>(null);
  let searchFieldRef = $state<HTMLDivElement | null>(null);

  function openSearch(): void {
    searchOpen = true;
    // Focus after the field exists in the DOM.
    requestAnimationFrame(() => searchInputRef?.focus());
  }

  function closeSearch(): void {
    searchOpen = false;
    if (searchValue) searchValue = '';
  }

  /**
   * Collapse an empty field only when focus truly leaves the search field.
   * The focus target can be the trailing scope selector's trigger (rendered
   * inside the cluster) or its portaled dropdown content (marked with
   * `data-search-floating`); both mean the user is still interacting with
   * search, so collapsing would unmount the selector before its menu opens.
   * A typed query always survives clicking away.
   */
  function handleSearchFocusOut(event: FocusEvent): void {
    if (searchValue.trim()) return;
    const next = event.relatedTarget;
    if (next instanceof Element && isSearchElement(next)) return;
    searchOpen = false;
  }

  function isSearchElement(element: Element): boolean {
    return Boolean(searchFieldRef?.contains(element) || element.closest('[data-search-floating]'));
  }

  function handleSearchKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSearch();
      return;
    }
    if (event.key === 'Enter' && searchSubmit) {
      event.preventDefault();
      searchSubmit();
    }
  }

  const ghostIconButtonClass =
    'shrink-0 text-muted-foreground hover:text-foreground';
  // The overflow menu folds operational actions on narrow layouts. It exists
  // whenever there is at least one folded entry: domain items, refresh, or row
  // height (rendered as a radio group).
  const hasOverflowMenu = $derived(
    Boolean((showOverflowMenu && menuItems) || onRefresh || rowHeight !== undefined),
  );
</script>

<header
  class="toolbar-bar shrink-0"
  data-window-chrome-leading
  data-window-chrome-row={windowChromeRow ? '' : undefined}
>
  <!--
    Responsive toolbar: one non-wrapping row at every width. The leading
    cluster flexes and absorbs overflow through its own scroll tracks; the
    action cluster stays pinned on the right and never shrinks. Below lg the
    purely operational actions fold into an overflow menu, while search,
    filters and the primary action stay reachable. Expanding search takes over
    the row on narrow viewports (the leading cluster hides until it closes).

    The row is a fixed 40px band with its 36px controls vertically centred.
    That leaves 2px above and below for corner badges/dots (filter count,
    check rule count, busy indicator), which overhang their triggers and
    would otherwise be clipped by the overflow-hidden console root above the
    header. Spacing is measured on this band, never on the tallest control:
    PageStack owns 24px from the nav above and 24px to the first page block.
  -->
  <div class="flex h-10 flex-nowrap items-center gap-x-3">
    {#if leading}
      <div
        class={searchOpen
          ? 'hidden lg:flex lg:min-w-0 lg:flex-1 lg:items-center lg:gap-2 lg:overflow-hidden'
          : 'flex min-w-0 flex-1 items-center gap-2'}
      >
        {@render leading()}
      </div>
    {/if}

    <div
      class={searchOpen
        ? 'flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 lg:w-auto lg:min-w-[28rem] lg:flex-[0_1_36rem]'
        : `flex min-w-0 flex-nowrap items-center justify-end gap-1 ${leading ? 'shrink-0' : 'flex-1'}`}
    >
      <Tooltip.Provider delayDuration={300}>
        {#if actionsStart}
          <!--
            Fixed controls pinned at the front of the action cluster, before
            search. Mirrors the leading cluster: they yield to the expanded
            search field below lg but stay visible on wide screens.
          -->
          <div
            class={searchOpen
              ? 'hidden shrink-0 items-center gap-0.5 lg:flex'
              : 'flex shrink-0 items-center gap-1'}
          >
            {@render actionsStart()}
          </div>
        {/if}

        {#if showSearch}
          {#if searchOpen}
          <!--
            Inline expansion: the search field takes a predictable width in
            the existing toolbar row while the leading cluster yields space.
          -->
          <div
            bind:this={searchFieldRef}
            class="flex h-9 min-w-0 flex-1 items-center gap-1.5"
            onfocusout={handleSearchFocusOut}
          >
            <Search class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <Input
              bind:ref={searchInputRef}
              bind:value={searchValue}
              type="search"
              placeholder={searchPlaceholder}
              aria-label={searchAriaLabel}
              class="h-9 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-label shadow-none placeholder:text-muted-foreground focus-visible:border-0 focus-visible:ring-0"
              onkeydown={handleSearchKeydown}
              onchange={() => searchSubmit?.()}
            />
            {#if searchTrailing}
              {@render searchTrailing()}
            {/if}
            <Button
              variant="ghost"
              size="icon-sm"
              class="shrink-0 text-muted-foreground hover:text-foreground"
              aria-label="Close search"
              onclick={closeSearch}
            >
              <X class="size-3.5" />
            </Button>
          </div>
        {:else}
          <Tooltip.Root>
            <Tooltip.Trigger>
              {#snippet child({ props })}
                <ToolbarChip
                  {...props}
                  label="Search"
                  priority="high"
                  aria-label={searchAriaLabel}
                  aria-expanded={false}
                  onclick={openSearch}
                >
                  {#snippet icon()}
                    <Search class="size-3.5" />
                  {/snippet}
                </ToolbarChip>
              {/snippet}
            </Tooltip.Trigger>
            <Tooltip.Content side="bottom" sideOffset={6} class="z-(--z-popover) text-caption">Search</Tooltip.Content>
          </Tooltip.Root>
          {/if}
        {/if}

        {#if !showSearch || !searchOpen}
          {#if filterTrigger}
            {@render filterTrigger()}
          {:else if showFiltersToggle}
            <!-- Filters keeps its own button at every width: its badge is how a
                 collapsed sidebar reports itself. -->
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <ToolbarChip
                    {...props}
                    label={filtersToggleLabel}
                    priority="high"
                    count={activeFilterCount > 0 ? activeFilterCount : null}
                    active={filtersOpen || activeFilterCount > 0}
                    onclick={() => (filtersOpen = !filtersOpen)}
                    aria-label={filtersOpen ? `Hide ${filtersToggleLabel.toLowerCase()}` : `Show ${filtersToggleLabel.toLowerCase()}`}
                    aria-pressed={filtersOpen}
                  >
                    {#snippet icon()}
                      <Filter class="size-3.5" />
                    {/snippet}
                  </ToolbarChip>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Content side="bottom" sideOffset={6} class="z-(--z-popover) text-caption">
                {activeFilterCount > 0
                  ? `${filtersToggleLabel} · ${activeFilterCount} active`
                  : filtersToggleLabel}
              </Tooltip.Content>
            </Tooltip.Root>
          {/if}

          <!-- Wide layout: each secondary action keeps its own icon button. A
               hairline separates the query controls (range, filters) from the
               dashboard/page operations that follow. -->
          <div class="hidden items-center gap-1 lg:flex">
            {#if showActionsSeparator && (columns || rowHeight !== undefined || actions || onRefresh)}
              <span class="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true"></span>
            {/if}
            {#if columns}
              <ColumnsMenu
                {columns}
                bind:visibleColumnIds
                bind:columnOrderIds
                buttonVariant="ghost"
                buttonSize="icon-lg"
                label="Columns"
                onReset={onResetColumns}
              />
            {/if}

            {#if rowHeight !== undefined}
              <RowHeightMenu
                bind:rowHeight
                variant="ghost"
                size="sm"
                showLabel
                label="Rows"
                priority="low"
                labelClass="toolbar-chip-label"
                buttonClass="toolbar-chip h-8 shrink-0 gap-1.5 rounded-full px-3 text-label font-medium text-muted-foreground shadow-none hover:text-foreground"
              />
            {/if}

            {#if actions}
              {@render actions()}
            {/if}

            {#if onRefresh}
              <Tooltip.Root>
                <Tooltip.Trigger>
                  {#snippet child({ props })}
                    <ToolbarChip
                      {...props}
                      label={refreshText}
                      priority="normal"
                      onclick={() => onRefresh?.()}
                      disabled={refreshing}
                      aria-label={refreshAriaLabel}
                    >
                      {#snippet icon()}
                        <RefreshCw class="size-3.5 {refreshing ? 'animate-spin' : ''}" />
                      {/snippet}
                    </ToolbarChip>
                  {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content side="bottom" sideOffset={6} class="z-(--z-popover) text-caption">
                  {refreshLabel}
                </Tooltip.Content>
              </Tooltip.Root>
            {/if}
          </div>

          <!-- Narrow layout: rich popovers keep their own triggers, while the
               purely operational actions and row height fold into one menu. -->
          <div class="flex items-center gap-0.5 lg:hidden">
            {#if narrowActions}
              {@render narrowActions()}
            {/if}

            {#if hasOverflowMenu}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  {#snippet child({ props })}
                    <Button
                      {...props}
                      variant="ghost"
                      size="icon-lg"
                      class="relative {ghostIconButtonClass}"
                      aria-label="More page actions"
                    >
                      <MoreHorizontal class="size-3.5" />
                      {#if overflowBusy || refreshing}
                        <span
                          class="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary"
                          aria-hidden="true"></span>
                      {/if}
                    </Button>
                  {/snippet}
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end" class="z-(--z-popover) w-52 rounded-md border-border">
                  {#if menuItems}
                    {@render menuItems()}
                  {/if}

                  {#if onRefresh}
                    <DropdownMenu.Item
                      class="cursor-pointer gap-2 text-label"
                      disabled={refreshing}
                      onclick={() => onRefresh?.()}
                    >
                      {#if refreshing}
                        <LoaderCircle class="size-3.5 animate-spin text-primary" />
                      {:else}
                        <RefreshCw class="size-3.5" />
                      {/if}
                      <span>{refreshLabel}</span>
                    </DropdownMenu.Item>
                  {/if}

                  {#if rowHeight !== undefined}
                    {#if menuItems || onRefresh}
                      <DropdownMenu.Separator />
                    {/if}
                    <DropdownMenu.Label class="text-caption font-medium text-muted-foreground">
                      Row height
                    </DropdownMenu.Label>
                    <DropdownMenu.RadioGroup bind:value={rowHeight}>
                      {#each rowHeightOptions as option (option.value)}
                        <DropdownMenu.RadioItem value={option.value} class="text-label">
                          {option.label}
                        </DropdownMenu.RadioItem>
                      {/each}
                    </DropdownMenu.RadioGroup>
                  {/if}
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            {/if}

            {#if columns}
              <ColumnsMenu
                {columns}
                bind:visibleColumnIds
                bind:columnOrderIds
                buttonVariant="ghost"
                buttonSize="icon-lg"
                buttonClass={ghostIconButtonClass}
                onReset={onResetColumns}
              />
            {/if}
          </div>
        {/if}
      </Tooltip.Provider>

      {#if primary}
        <div class="ml-3 shrink-0">{@render primary()}</div>
      {/if}
    </div>
  </div>

  {#if secondary}
    <div class="mt-2">{@render secondary()}</div>
  {/if}
</header>
