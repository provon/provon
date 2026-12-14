<script lang="ts">
  import type { WidgetDefinition } from '@provon/observability/dashboards/definition';
  import { mergeProps } from 'bits-ui';
  import Check from '@lucide/svelte/icons/check';
  import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
  import ChartColumn from '@lucide/svelte/icons/chart-column';
  import Copy from '@lucide/svelte/icons/copy';
  import Edit3 from '@lucide/svelte/icons/edit-3';
  import Filter from '@lucide/svelte/icons/filter';
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import Minimize2 from '@lucide/svelte/icons/minimize-2';
  import Plus from '@lucide/svelte/icons/plus';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Search from '@lucide/svelte/icons/search';
  import Star from '@lucide/svelte/icons/star';
  import Trash from '@lucide/svelte/icons/trash';
  import Waypoints from '@lucide/svelte/icons/waypoints';
  import X from '@lucide/svelte/icons/x';
  import { retentionWindowLimitMs } from '$lib/workspace/retention-window';
import AutoRefreshIntervalMenu from '$lib/components/ui/auto-refresh/AutoRefreshIntervalMenu.svelte';
  import { autoRefreshOptions } from '$lib/components/ui/auto-refresh/auto-refresh-options';
  import TimeRangeSelect from '$lib/components/ui/time-range-select/TimeRangeSelect.svelte';
  import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
  import ToolbarScrollTrack from '$lib/components/shell/ToolbarScrollTrack.svelte';
  import PresetViewTabs, {
    type PresetView,
  } from '$lib/components/data-views/PresetViewTabs.svelte';
  import { Button } from '$lib/components/ui/button';
  import { Segmented } from '$lib/components/ui/segmented/index.js';
  import * as Dialog from '$lib/components/ui/dialog';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
  import { Input } from '$lib/components/ui/input';
  import * as Popover from '$lib/components/ui/popover';
  import * as Select from '$lib/components/ui/select';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import type { DashboardSummary, MetricFilter } from '@provon/observability/dashboards/definition';
  import { defaultTimeRange } from '@provon/observability/time-range';
  import {
    filterColumnOptions,
    filterColumnSuggestedValues,
    filterColumnValueType,
    filterOperatorsForColumn,
  } from './widget-config';
  import {
    countDashboardPageFilters,
    cloneDashboardPageFilters,
    createDashboardPageFilter,
    normalizeDashboardPageFilters,
    updateDashboardPageFilterColumn,
    type DashboardPageFilters,
  } from './dashboard-filter-model';
  import {
    configuredDashboardDefaultTimeRange,
    dashboardTimeRangeOptions,
  } from './dashboard-default-time-range';

  let {
    range = $bindable(defaultTimeRange),
    pageFilters = $bindable(),
    projectId,
    urlHasExplicitRange = false,
    dashboards,
    activeDashboardId,
    activeDashboardName,
    defaultDashboardId,
    hasUnsavedChanges,
    isSaving,
    streamActive,
    canEdit,
    isFullscreen,
    fullscreenSupported,
    onSelectDashboard,
    onCreateDashboard,
    onDuplicateDashboard,
    onRenameDashboard,
    onDeleteDashboard,
    onSetDefaultDashboard,
    onSave,
    onDiscardChanges,
    onAddWidget,
    onRefresh,
    onToggleFullscreen,
  }: {
    range: string;
    pageFilters: DashboardPageFilters;
    projectId: string;
    urlHasExplicitRange?: boolean;
    dashboards: DashboardSummary[];
    activeDashboardId: string;
    activeDashboardName: string;
    defaultDashboardId: string | null;
    hasUnsavedChanges: boolean;
    isSaving: boolean;
    streamActive: boolean;
    canEdit: boolean;
    isFullscreen: boolean;
    fullscreenSupported: boolean;
    onSelectDashboard: (dashboardId: string) => void | Promise<void>;
    onCreateDashboard: (name: string) => boolean | Promise<boolean>;
    onDuplicateDashboard: (dashboardId: string) => void | Promise<void>;
    onRenameDashboard: (dashboardId: string, name: string) => void | Promise<void>;
    onDeleteDashboard: (dashboardId: string) => void | Promise<void>;
    onSetDefaultDashboard: (dashboardId: string) => void | Promise<void>;
    onSave: () => void | Promise<void>;
    onDiscardChanges: () => void;
    onAddWidget: (kind?: WidgetDefinition['kind']) => void;
    onRefresh: () => void;
    onToggleFullscreen: () => void;
  } = $props();

  const activePageFilterCount = $derived(countDashboardPageFilters(pageFilters));
  const editingEnabled = $derived(canEdit && !isFullscreen);
  // Horizontal dashboard preset-view switcher. The default dashboard carries a star.
  const dashboardViews = $derived<PresetView[]>(
    dashboards.map((dashboard) => ({
      id: dashboard.id,
      label: dashboard.name,
      icon: dashboard.isDefault ? Star : undefined,
    })),
  );
  let filterPopoverOpen = $state(false);
  let dashboardActionPending = $state(false);
  let renameDialogOpen = $state(false);
  let renameTargetId = $state<string | null>(null);
  let editingDashboardName = $state('');
  let renameInputElement: HTMLInputElement | null = $state(null);
  let filterPopoverWasOpen = false;
  let draftPageFilters = $state<DashboardPageFilters>(cloneDashboardPageFilters());
  let addFilterMenuOpen = $state(false);
  let filterFieldQuery = $state('');

  const booleanFilterValueOptions = [
    { value: 'true', label: 'true' },
    { value: 'false', label: 'false' },
  ] as const;

  const filterFieldQueryNormalized = $derived(filterFieldQuery.trim().toLowerCase());
  const filteredFilterColumnOptions = $derived(
    filterColumnOptions.filter(
      (option) =>
        option.label.toLowerCase().includes(filterFieldQueryNormalized) ||
        option.value.toLowerCase().includes(filterFieldQueryNormalized),
    ),
  );

  function serializePageFilters(filters: DashboardPageFilters): string {
    return JSON.stringify(
      normalizeDashboardPageFilters(filters).map((filter) => [
        filter.column,
        filter.operator,
        String(filter.value),
      ]),
    );
  }

  const draftFiltersDirty = $derived(
    serializePageFilters(draftPageFilters) !== serializePageFilters(pageFilters),
  );
  const draftFiltersValid = $derived(
    draftPageFilters.every((filter) => normalizeDashboardPageFilters([filter]).length === 1),
  );
  const canApplyDraftFilters = $derived(draftFiltersDirty && draftFiltersValid);
  const renameTarget = $derived(
    renameTargetId ? (dashboards.find((dashboard) => dashboard.id === renameTargetId) ?? null) : null,
  );
  const renameDialogBusy = $derived(dashboardActionPending);
  const renameDialogSaveDisabled = $derived(
    dashboardActionPending ||
      !editingDashboardName.trim() ||
      editingDashboardName.trim() === renameTarget?.name,
  );

  // Auto-refresh interval (seconds, '0' = off). Owned here so the wide ghost
  // interval menu and the narrow overflow radio group bind the same value and
  // the timer keeps running regardless of which control is mounted.
  let autoRefreshInterval = $state('0');
  $effect(() => {
    const intervalSeconds = Number.parseInt(autoRefreshInterval, 10);
    if (streamActive || intervalSeconds <= 0) return;
    const timer = window.setInterval(() => onRefresh(), intervalSeconds * 1000);
    return () => window.clearInterval(timer);
  });

  $effect(() => {
    if (filterPopoverOpen && !filterPopoverWasOpen) {
      draftPageFilters = cloneDashboardPageFilters(pageFilters);
    }
    filterPopoverWasOpen = filterPopoverOpen;
  });

  $effect(() => {
    if (renameDialogOpen) {
      // Focus after the dialog input mounts.
      requestAnimationFrame(() => renameInputElement?.select());
    }
  });

  async function selectDashboard(dashboardId: string) {
    if (dashboardId === activeDashboardId) return;
    await onSelectDashboard(dashboardId);
  }

  async function createDashboard() {
    if (dashboardActionPending) return;
    dashboardActionPending = true;
    try {
      await onCreateDashboard('');
    } finally {
      dashboardActionPending = false;
    }
  }

  function openRenameDialog(dashboardId: string) {
    const dashboard = dashboards.find((item) => item.id === dashboardId);
    if (!dashboard) return;
    renameTargetId = dashboard.id;
    editingDashboardName = dashboard.name;
    renameDialogOpen = true;
  }

  async function submitRenameDialog() {
    const name = editingDashboardName.trim();
    if (!renameTargetId || !name || name === renameTarget?.name || dashboardActionPending) {
      renameDialogOpen = false;
      return;
    }
    dashboardActionPending = true;
    try {
      await onRenameDashboard(renameTargetId, name);
      renameDialogOpen = false;
    } finally {
      dashboardActionPending = false;
    }
  }

  async function duplicateDashboard(dashboardId: string) {
    if (dashboardActionPending) return;
    dashboardActionPending = true;
    try {
      await onDuplicateDashboard(dashboardId);
    } finally {
      dashboardActionPending = false;
    }
  }

  async function deleteDashboard(dashboardId: string) {
    if (dashboardActionPending || dashboards.length <= 1) return;
    dashboardActionPending = true;
    try {
      await onDeleteDashboard(dashboardId);
    } finally {
      dashboardActionPending = false;
    }
  }

  async function setDashboardDefault(dashboardId: string) {
    if (dashboardActionPending || dashboardId === defaultDashboardId) return;
    dashboardActionPending = true;
    try {
      await onSetDefaultDashboard(dashboardId);
    } finally {
      dashboardActionPending = false;
    }
  }

  function addPageFilter(column: string) {
    draftPageFilters = [...draftPageFilters, createDashboardPageFilter(column)];
  }

  function filterColumnTypeHint(column: string): string {
    const valueType = filterColumnValueType(column);
    if (valueType === 'number') return 'Number';
    if (valueType === 'boolean') return 'Toggle';
    if (filterColumnSuggestedValues(column).length > 0) return 'Enum';
    return 'Text';
  }

  function handleAddFilterMenuOpenChange(open: boolean) {
    addFilterMenuOpen = open;
    if (!open) filterFieldQuery = '';
  }

  function handleFilterFieldKeydown(event: KeyboardEvent) {
    // Keep Escape scoped to the field menu instead of closing the whole popover.
    if (event.key === 'Escape') {
      event.stopPropagation();
      addFilterMenuOpen = false;
    }
  }

  function updateFilterColumn(index: number, column: string) {
    draftPageFilters = draftPageFilters.map((filter, filterIndex) =>
      filterIndex === index ? updateDashboardPageFilterColumn(filter, column) : filter,
    );
  }

  function updateFilterOperator(index: number, operator: MetricFilter['operator']) {
    draftPageFilters = draftPageFilters.map((filter, filterIndex) =>
      filterIndex === index ? { ...filter, operator } : filter,
    );
  }

  function updateFilterValue(index: number, value: string | boolean) {
    draftPageFilters = draftPageFilters.map((filter, filterIndex) => {
      if (filterIndex !== index) return filter;
      const valueType = filterColumnValueType(filter.column);
      return {
        ...filter,
        value: valueType === 'number' ? Number(value) : value,
      };
    });
  }

  function removePageFilter(index: number) {
    draftPageFilters = draftPageFilters.filter((_, filterIndex) => filterIndex !== index);
  }

  function clearDraftFilters() {
    draftPageFilters = [];
  }

  function closeFilterPopover() {
    draftPageFilters = cloneDashboardPageFilters(pageFilters);
    filterPopoverOpen = false;
  }

  function applyDraftFilters() {
    pageFilters = normalizeDashboardPageFilters(draftPageFilters);
    filterPopoverOpen = false;
  }
</script>

<!--
  Borderless console toolbar shared with the Traces/Findings consoles:
  horizontal dashboard tabs lead the left cluster, the time-range select pins
  the front of the right action cluster, ghost icon actions + primary CTA
  follow, and operational actions fold into an overflow menu below `lg`.
-->
<PageToolbar
  showSearch={false}
  showFiltersToggle={false}
  showActionsSeparator={false}
  {onRefresh}
  refreshing={streamActive}
  refreshAriaLabel="Refresh dashboard"
  refreshLabel="Refresh dashboard"
>
  {#snippet actionsStart()}
    <TimeRangeSelect
      bind:value={range}
      options={dashboardTimeRangeOptions(configuredDashboardDefaultTimeRange())}
      remember={{ projectId, view: 'analysis', urlHasExplicitRange }}
      align="start"
      maxDurationMs={$retentionWindowLimitMs}
      class="h-9"
    />
  {/snippet}

  {#snippet leading()}
    <h1 class="sr-only">{activeDashboardName}</h1>
    <!--
      Per-tab context menu for the dashboard switcher. Declared outside the
      scroll track: a snippet placed as a direct child of a component is passed
      to that component as a prop, and ToolbarScrollTrack only accepts children.
      Each pill owns its context menu: click the selected pill (or right-click
      any pill) to rename, duplicate, default or delete that dashboard.
    -->
    {#snippet dashboardTabMenu(view: PresetView)}
      <DropdownMenu.Content
        align="start"
        sideOffset={6}
        class="z-(--z-popover) w-44 rounded-md border-border"
      >
        <DropdownMenu.Group>
          <DropdownMenu.Item
            onclick={() => openRenameDialog(view.id)}
            class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label"
          >
            <Edit3 class="size-3.5 text-muted-foreground" />
            <span>Rename</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onclick={() => void duplicateDashboard(view.id)}
            class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label"
          >
            <Copy class="size-3.5 text-muted-foreground" />
            <span>Duplicate</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onclick={() => void setDashboardDefault(view.id)}
            disabled={view.id === defaultDashboardId}
            title={view.id === defaultDashboardId
              ? 'This is the default dashboard'
              : 'Set as default dashboard'}
            class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label"
          >
            <Star class="size-3.5 text-muted-foreground" />
            <span>{view.id === defaultDashboardId ? 'Default dashboard' : 'Set as default'}</span>
          </DropdownMenu.Item>
          <DropdownMenu.Separator />
          <DropdownMenu.Item
            variant="destructive"
            onclick={() => void deleteDashboard(view.id)}
            disabled={dashboards.length <= 1}
            class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label text-destructive hover:bg-accent hover:text-destructive focus:bg-accent! focus:text-destructive! focus:**:text-destructive!"
          >
            <Trash class="size-3.5" />
            <span>Delete</span>
          </DropdownMenu.Item>
        </DropdownMenu.Group>
      </DropdownMenu.Content>
    {/snippet}

    <div class="flex min-w-0 flex-1 items-center gap-2">
      <!-- The shared scroll track lets the tabs scroll horizontally when a
           project owns many dashboards. It sizes to its tabs instead of
           filling the row (flex-[0_1_auto] overrides the track's flex-1) so
           the new-dashboard control sits immediately after the last tab,
           browser-tab style, and stays pinned there even while the track
           scrolls. -->
      <ToolbarScrollTrack class="flex-[0_1_auto]">
        <PresetViewTabs
          views={dashboardViews}
          selectedId={activeDashboardId}
          onSelect={(id) => void selectDashboard(id)}
          label="Dashboards"
          tabMenu={editingEnabled ? dashboardTabMenu : undefined}
        />
      </ToolbarScrollTrack>

      {#if editingEnabled}
        <Tooltip.Provider delayDuration={300}>
          <Tooltip.Root>
            <Tooltip.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="ghost"
                  size="icon-lg"
                  class="shrink-0 text-muted-foreground hover:text-foreground"
                  onclick={createDashboard}
                  disabled={dashboardActionPending}
                  aria-label="New dashboard"
                  title="New dashboard"
                >
                  <Plus class="size-3.5" />
                </Button>
              {/snippet}
            </Tooltip.Trigger>
            <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">New dashboard</Tooltip.Content>
          </Tooltip.Root>
        </Tooltip.Provider>
      {/if}
    </div>
  {/snippet}

  {#snippet filterTrigger()}
    <Popover.Root bind:open={filterPopoverOpen}>
      <Tooltip.Root disableCloseOnTriggerClick>
        <Tooltip.Trigger>
          {#snippet child({ props: tooltipProps })}
            <Popover.Trigger>
              {#snippet child({ props: popoverProps })}
                {@const triggerProps = mergeProps(tooltipProps, popoverProps)}
                <Button
                  {...triggerProps}
                  variant="ghost"
                  size="icon-lg"
                  class="relative shrink-0 text-muted-foreground hover:text-foreground {filterPopoverOpen ||
                  activePageFilterCount > 0
                    ? 'bg-muted text-foreground'
                    : ''}"
                  aria-label="Filters"
                  aria-pressed={filterPopoverOpen}
                >
                  <Filter class="size-3.5" />
                  {#if activePageFilterCount > 0}
                    <span
                      class="absolute -top-0.5 -right-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-micro font-medium leading-none tabular-nums text-primary-foreground"
                    >
                      {activePageFilterCount}
                    </span>
                  {/if}
                </Button>
              {/snippet}
            </Popover.Trigger>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">
          {activePageFilterCount > 0 ? `Filters · ${activePageFilterCount} active` : 'Filters'}
        </Tooltip.Content>
      </Tooltip.Root>
      <Popover.Content align="end" sideOffset={8} class="w-(--width-popover-md) max-w-[calc(100vw-2rem)] gap-0 overflow-hidden rounded-lg border-border p-0">
        <div class="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
          <div class="flex min-w-0 items-baseline gap-2">
            <h3 class="text-body font-medium text-foreground">Filters</h3>
            {#if draftFiltersDirty}
              <span class="inline-flex shrink-0 items-center gap-1.5 text-micro font-medium text-warning-muted-foreground">
                <span class="size-1.5 self-center rounded-full bg-warning" aria-hidden="true"></span>Unsaved changes
              </span>
            {:else if activePageFilterCount > 0}
              <span class="shrink-0 text-micro text-muted-foreground">{activePageFilterCount} applied</span>
            {/if}
          </div>
          <div class="flex items-center gap-0.5">
            {#if draftPageFilters.length > 0}
              <Button variant="ghost" size="sm" class="h-7 gap-1 rounded-md px-2 text-caption font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground" onclick={clearDraftFilters}>
                <X class="size-3.5" />Clear all
              </Button>
            {/if}
            <Button variant="ghost" size="icon" class="size-7 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground" onclick={closeFilterPopover} aria-label="Close filters">
              <X class="size-3.5" />
            </Button>
          </div>
        </div>

        <div class="px-3 pb-2">
          {#if draftPageFilters.length === 0}
            <div class="mb-2 flex items-center gap-2.5 rounded-md bg-muted/50 px-3 py-2.5">
              <span class="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <Filter class="size-3.5" />
              </span>
              <div class="min-w-0">
                <p class="text-caption font-medium text-foreground">No filters yet</p>
                <p class="text-micro leading-snug text-muted-foreground">Add a condition to narrow every widget.</p>
              </div>
            </div>
          {:else}
            {#if draftPageFilters.length >= 2}
              <p class="mb-1.5 text-micro font-medium tracking-wide text-muted-foreground">Match all · AND</p>
            {/if}
            <div class="mb-2 space-y-1.5">
              {#each draftPageFilters as filter, filterIndex}
                {@const filterLabel = filterColumnOptions.find((option) => option.value === filter.column)?.label ?? filter.column}
                <div class="group grid grid-cols-[minmax(0,1.35fr)_76px_minmax(0,1fr)_28px] items-center gap-1.5">
                  <Select.Root
                    type="single"
                    value={filter.column}
                    onValueChange={(value) => updateFilterColumn(filterIndex, value)}
                  >
                    <Select.Trigger title={filterLabel} class="!h-8 w-full min-w-0 rounded-md border border-border bg-card px-2.5 text-caption shadow-none hover:bg-muted [&>span]:min-w-0">
                      {filterLabel}
                    </Select.Trigger>
                    <Select.Content class="max-h-[320px] rounded-md border-border">
                      {#each filterColumnOptions as option}
                        <Select.Item value={option.value} class="rounded-md text-label">{option.label}</Select.Item>
                      {/each}
                    </Select.Content>
                  </Select.Root>

                  <Select.Root
                    type="single"
                    value={filter.operator}
                    onValueChange={(value) => updateFilterOperator(filterIndex, value as MetricFilter['operator'])}
                  >
                    <Select.Trigger class="!h-8 w-full justify-center rounded-md border border-border bg-card px-2 text-caption shadow-none hover:bg-muted">
                      {filterOperatorsForColumn(filter.column).find((option) => option.value === filter.operator)?.label ?? filter.operator}
                    </Select.Trigger>
                    <Select.Content class="rounded-md border-border">
                      {#each filterOperatorsForColumn(filter.column) as option}
                        <Select.Item value={option.value} class="justify-center rounded-md text-label">{option.label}</Select.Item>
                      {/each}
                    </Select.Content>
                  </Select.Root>

                  {#if filterColumnValueType(filter.column) === 'boolean'}
                    <Segmented
                      value={filter.value === false ? 'false' : 'true'}
                      onValueChange={(value) => updateFilterValue(filterIndex, value === 'true')}
                      ariaLabel={`${filterLabel} value`}
                      options={booleanFilterValueOptions}
                      class="h-8 w-full items-center rounded-md border border-border bg-card p-0 font-sans text-caption [&>button]:h-7.5 [&>button]:flex-1"
                    />
                  {:else if filterColumnSuggestedValues(filter.column).length > 0}
                    {@const suggestedValues = filterColumnSuggestedValues(filter.column)}
                    <Select.Root
                      type="single"
                      value={String(filter.value ?? '')}
                      onValueChange={(value) => updateFilterValue(filterIndex, value)}
                    >
                      <Select.Trigger title={filter.value === '' ? undefined : String(filter.value)} class="!h-8 w-full min-w-0 rounded-md border border-border bg-card px-2.5 text-caption shadow-none hover:bg-muted data-placeholder:text-muted-foreground [&>span]:min-w-0">
                        {filter.value === '' ? 'Select value' : String(filter.value)}
                      </Select.Trigger>
                      <Select.Content class="max-h-[320px] rounded-md border-border">
                        {#each suggestedValues as suggestedValue}
                          <Select.Item value={suggestedValue} class="rounded-md text-label">{suggestedValue}</Select.Item>
                        {/each}
                      </Select.Content>
                    </Select.Root>
                  {:else}
                    <Input
                      type={filterColumnValueType(filter.column) === 'number' ? 'number' : 'text'}
                      value={String(filter.value ?? '')}
                      oninput={(event) => updateFilterValue(filterIndex, (event.currentTarget as HTMLInputElement).value)}
                      placeholder="Value…"
                      aria-label={`${filterLabel} value`}
                      class="h-8 min-w-0 rounded-md border-border bg-card text-caption shadow-none focus-visible:ring-1 focus-visible:ring-primary/20"
                    />
                  {/if}

                  <Button
                    variant="ghost"
                    size="icon"
                    onclick={() => removePageFilter(filterIndex)}
                    class="size-7 justify-self-end rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100 max-lg:opacity-100"
                    title="Remove filter"
                    aria-label={`Remove ${filterLabel} filter`}
                  >
                    <X class="size-3.5" />
                  </Button>
                </div>
              {/each}
            </div>
          {/if}
        </div>

        <div class="flex items-center justify-between gap-2 border-t border-border px-3 py-2.5">
          <DropdownMenu.Root open={addFilterMenuOpen} onOpenChange={handleAddFilterMenuOpenChange}>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="outline"
                  size="sm"
                  class="h-8 shrink-0 gap-1.5 rounded-md px-2.5 text-caption font-medium shadow-none hover:bg-sidebar-accent"
                >
                  <Plus class="size-3.5" /> Add filter
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start" sideOffset={8} class="w-60 rounded-md border-border p-0">
              <div class="p-2">
                <div class="relative">
                  <Search class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    bind:value={filterFieldQuery}
                    type="search"
                    placeholder="Search fields…"
                    aria-label="Search filter fields"
                    class="h-8 rounded-full bg-muted/60 pl-8 pr-2 text-caption shadow-none"
                    onkeydown={handleFilterFieldKeydown}
                  />
                </div>
              </div>
              <DropdownMenu.Separator />
              <div class="max-h-64 overflow-y-auto p-1">
                {#each filteredFilterColumnOptions as option (option.value)}
                  <DropdownMenu.Item
                    class="cursor-pointer gap-2 rounded-md px-2 py-1.5 text-caption"
                    onclick={() => addPageFilter(option.value)}
                  >
                    <span class="flex-1 truncate">{option.label}</span>
                    <span class="text-micro text-muted-foreground">{filterColumnTypeHint(option.value)}</span>
                  </DropdownMenu.Item>
                {/each}
                {#if filteredFilterColumnOptions.length === 0}
                  <div class="px-2 py-2 text-caption text-muted-foreground">No fields match “{filterFieldQuery}”.</div>
                {/if}
              </div>
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          <div class="flex shrink-0 items-center gap-2">
            <Button variant="ghost" size="sm" class="h-8 rounded-md px-3 text-label font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground" onclick={closeFilterPopover}>Cancel</Button>
            <Button size="sm" class="h-8 rounded-md px-3 text-label font-medium shadow-none" disabled={!canApplyDraftFilters} onclick={applyDraftFilters}>Apply</Button>
          </div>
        </div>
      </Popover.Content>
    </Popover.Root>
  {/snippet}

  {#snippet actions()}
    <AutoRefreshIntervalMenu bind:value={autoRefreshInterval} />

    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="icon-lg"
            class="shrink-0 text-muted-foreground hover:text-foreground"
            onclick={onToggleFullscreen}
            disabled={!fullscreenSupported}
            title={isFullscreen ? 'Exit dashboard fullscreen' : 'Show dashboard fullscreen'}
            aria-label={isFullscreen ? 'Exit dashboard fullscreen' : 'Show dashboard fullscreen'}
            aria-pressed={isFullscreen}
          >
            {#if isFullscreen}
              <Minimize2 class="size-3.5" />
            {:else}
              <Maximize2 class="size-3.5" />
            {/if}
          </Button>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">
        {isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
      </Tooltip.Content>
    </Tooltip.Root>

    {#if editingEnabled && hasUnsavedChanges}
      <span class="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true"></span>
      <Button
        variant="ghost"
        size="sm"
        onclick={onDiscardChanges}
        disabled={isSaving}
        class="h-9 shrink-0 gap-1.5 rounded-md px-2.5 text-label font-medium text-muted-foreground hover:text-foreground"
        title="Discard dashboard changes"
      >
        <X class="size-3.5" /> Discard
      </Button>
      <Button
        variant="default"
        size="sm"
        onclick={onSave}
        disabled={isSaving}
        class="h-9 shrink-0 gap-1.5 rounded-md px-3 text-label font-medium shadow-none"
        title="Save dashboard layout"
      >
        {#if isSaving}
          <RefreshCw class="size-3.5 animate-spin" /> Saving...
        {:else}
          <CheckCircle2 class="size-3.5" /> Save
        {/if}
      </Button>
    {/if}
  {/snippet}

  {#snippet narrowActions()}
    {#if editingEnabled && hasUnsavedChanges}
      <Tooltip.Root>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="ghost"
              size="icon-lg"
              class="shrink-0 text-muted-foreground hover:text-foreground"
              onclick={onDiscardChanges}
              disabled={isSaving}
              aria-label="Discard dashboard changes"
            >
              <X class="size-3.5" />
            </Button>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">Discard changes</Tooltip.Content>
      </Tooltip.Root>
      <Tooltip.Root>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="default"
              size="icon-lg"
              class="shrink-0"
              onclick={onSave}
              disabled={isSaving}
              aria-label="Save dashboard layout"
            >
              {#if isSaving}
                <RefreshCw class="size-3.5 animate-spin" />
              {:else}
                <Check class="size-3.5" />
              {/if}
            </Button>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">Save changes</Tooltip.Content>
      </Tooltip.Root>
    {/if}
  {/snippet}

  {#snippet menuItems()}
    <DropdownMenu.Item
      class="cursor-pointer gap-2 text-label"
      onclick={onToggleFullscreen}
      disabled={!fullscreenSupported}
    >
      {#if isFullscreen}
        <Minimize2 class="size-3.5" />
      {:else}
        <Maximize2 class="size-3.5" />
      {/if}
      <span>{isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}</span>
    </DropdownMenu.Item>
    <DropdownMenu.Separator />
    <DropdownMenu.Label class="text-caption font-medium text-muted-foreground">
      Auto-refresh
    </DropdownMenu.Label>
    <DropdownMenu.RadioGroup bind:value={autoRefreshInterval}>
      {#each autoRefreshOptions as option (option.value)}
        <DropdownMenu.RadioItem value={option.value} class="text-label">
          {option.label}
        </DropdownMenu.RadioItem>
      {/each}
    </DropdownMenu.RadioGroup>
  {/snippet}

  {#snippet primary()}
    {#if editingEnabled}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <Button {...props} variant="outline" class="h-9 shrink-0 gap-1.5 text-label shadow-none max-lg:aspect-square max-lg:px-0" aria-label="Add widget">
              <Plus class="size-3.5" /><span class="max-lg:hidden">Add Widget</span>
            </Button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" class="w-72">
          <DropdownMenu.Item class="items-start gap-2.5 py-2" onclick={() => onAddWidget('query')}>
            <ChartColumn class="mt-0.5 size-4 text-muted-foreground" />
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="whitespace-nowrap font-medium text-foreground">Chart or table</span>
              <span class="text-caption text-muted-foreground">Summarize spans or findings.</span>
            </span>
          </DropdownMenu.Item>
          <DropdownMenu.Item class="items-start gap-2.5 py-2" onclick={() => onAddWidget('search')}>
            <Search class="mt-0.5 size-4 text-muted-foreground" />
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="whitespace-nowrap font-medium text-foreground">Trace search</span>
              <span class="text-caption text-muted-foreground">Jump to matching traces and spans.</span>
            </span>
          </DropdownMenu.Item>
          <DropdownMenu.Item class="items-start gap-2.5 py-2" onclick={() => onAddWidget('system-topology')}>
            <Waypoints class="mt-0.5 size-4 text-muted-foreground" />
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="whitespace-nowrap font-medium text-foreground">System map</span>
              <span class="text-caption text-muted-foreground">Live view of your gateway, guardrails, and trace capture.</span>
            </span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    {/if}
  {/snippet}
</PageToolbar>

<!-- Rename the active dashboard; replaces the former inline popover editor. -->
<Dialog.Root bind:open={renameDialogOpen}>
  <Dialog.Content class="rounded-md border-border shadow-none sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Rename dashboard</Dialog.Title>
      <Dialog.Description>Choose a name shown in the dashboard switcher.</Dialog.Description>
    </Dialog.Header>
    <div class="my-4">
      <Input
        bind:ref={renameInputElement}
        bind:value={editingDashboardName}
        aria-label="Dashboard name"
        class="h-8 rounded-md text-body shadow-none focus-visible:ring-1 focus-visible:ring-primary/20"
        onkeydown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void submitRenameDialog();
          }
          event.stopPropagation();
        }}
      />
    </div>
    <Dialog.Footer>
      <Button
        variant="outline"
        class="h-8 rounded-md text-label font-medium shadow-none"
        onclick={() => (renameDialogOpen = false)}
      >
        Cancel
      </Button>
      <Button
        class="h-8 rounded-md px-3 text-label font-medium shadow-none"
        disabled={renameDialogSaveDisabled}
        onclick={() => void submitRenameDialog()}
      >
        {#if renameDialogBusy}
          <RefreshCw class="size-3.5 animate-spin" /> Saving
        {:else}
          Save
        {/if}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
