<script lang="ts">
  import ConsoleLayout from '$lib/components/data-views/ConsoleLayout.svelte';
  import EntityDataTable from '$lib/components/data-views/EntityDataTable.svelte';
  import FacetedFilterSidebar from '$lib/components/data-views/FacetedFilterSidebar.svelte';
  import PresetViewTabs, { type PresetView } from '$lib/components/data-views/PresetViewTabs.svelte';
  import ToolbarScrollTrack from '$lib/components/shell/ToolbarScrollTrack.svelte';
  import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
  import PrimaryAction from '$lib/components/shell/PrimaryAction.svelte';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import { defaultRowHeight } from '$lib/components/data-views/row-height-options';
  import type { ActiveFilterSummary, FacetState, RowHeight } from '$lib/components/data-views/types';
  import {
    buildActiveFilterSummaries,
    removeActiveFilterFromState,
  } from '$lib/components/data-views/filter-model';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import { Progress } from '$lib/components/ui/progress';
  import * as Tabs from '$lib/components/ui/tabs';
  import Check from '@lucide/svelte/icons/check';
  import Clock from '@lucide/svelte/icons/clock';
  import Copy from '@lucide/svelte/icons/copy';
  import History from '@lucide/svelte/icons/history';
  import Infinity from '@lucide/svelte/icons/infinity';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Plus from '@lucide/svelte/icons/plus';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import X from '@lucide/svelte/icons/x';
  import { toast } from 'svelte-sonner';
  import LimitEditor from './LimitEditor.svelte';
  import {
    absoluteTime,
    formatInteger,
    formatLimitValue,
    limitDisplayName,
    limitUsagePercent,
    relativeTime,
    type ApiKeyLimitPolicyView,
  } from './limit-format';
  import {
    apiKeyColumns,
    apiKeyFacets,
    apiKeyRows,
    applyApiKeyFilters,
    clearPresetOwnedFacet,
    defaultVisibleApiKeyColumns,
    presetCounts,
    type ApiKeyConsoleRow,
    type ApiKeyPresetId,
    type ProjectApiKey,
  } from './api-keys-console.view-model';

  type TableHandle = { resetColumnSizing: () => void };

  let {
    organizationId,
    apiKeys,
    canManage,
    newKeyId = null,
    onCreate,
    onEdit,
    onRevoke,
    onBulkRevoke,
    onAddLimit,
    onDeleteLimit,
    onReload,
  } = $props<{
    organizationId: string;
    apiKeys: ProjectApiKey[];
    canManage: boolean;
    newKeyId?: string | null;
    onCreate: () => void;
    onEdit: (apiKey: ProjectApiKey) => void;
    onRevoke: (apiKey: ProjectApiKey) => void;
    onBulkRevoke: (apiKeys: ProjectApiKey[]) => Promise<void>;
    onAddLimit: (apiKey: ProjectApiKey) => void;
    onDeleteLimit: (apiKey: ProjectApiKey, entry: ApiKeyLimitPolicyView) => void;
    onReload: () => Promise<void>;
  }>();

  let query = $state('');
  let preset = $state<ApiKeyPresetId>('all');
  let facetState = $state<FacetState>({});
  let showFilters = $state(false);
  let rowHeight = $state<RowHeight>(defaultRowHeight);
  let visibleColumnIds = $state<string[]>(defaultVisibleApiKeyColumns());
  let columnOrderIds = $state<string[]>(apiKeyColumns.map((column) => column.id));
  let selectedRowKey = $state<string | null>(null);
  let selectedRowKeys = $state<string[]>([]);
  let bulkRevokeOpen = $state(false);
  let bulkRevoking = $state(false);
  let tableRef = $state<TableHandle | null>(null);

  const rows = $derived(apiKeyRows(apiKeys));
  const counts = $derived(presetCounts(rows));
  const views = $derived<PresetView[]>([
    { id: 'all', label: 'All', count: counts.all, icon: KeyRound },
    { id: 'used', label: 'Used', count: counts.used, icon: History },
    { id: 'never-used', label: 'Never used', count: counts['never-used'], icon: Clock },
    { id: 'guarded', label: 'Guarded', count: counts.guarded, icon: ShieldCheck },
    { id: 'unguarded', label: 'No limits', count: counts.unguarded, icon: Infinity },
  ]);
  const facets = $derived(apiKeyFacets(rows, preset));
  const filteredRows = $derived(applyApiKeyFilters(rows, { query, preset, facetState }));
  const selectedRows = $derived(rows.filter((row) => selectedRowKeys.includes(row.key)));
  const selectedRow = $derived(rows.find((row) => row.key === selectedRowKey) ?? null);
  const activeFilters = $derived(buildActiveFilterSummaries({
    query,
    facetState,
    facets,
    includeDateRange: false,
  }));
  const activeFilterCount = $derived(
    Object.values(facetState).reduce((sum, values) => sum + values.length, 0),
  );

  function selectPreset(id: string): void {
    preset = id as ApiKeyPresetId;
    facetState = clearPresetOwnedFacet(facetState, preset);
  }

  function resetFilters(): void {
    query = '';
    preset = 'all';
    facetState = {};
  }

  function removeFilter(filter: ActiveFilterSummary): void {
    if (filter.kind === 'search') query = '';
    if (filter.kind === 'facet') facetState = removeActiveFilterFromState(filter, facetState);
  }

  function toggleRowSelection(row: ApiKeyConsoleRow, selected: boolean): void {
    selectedRowKeys = selected
      ? [...new Set([...selectedRowKeys, row.key])]
      : selectedRowKeys.filter((key) => key !== row.key);
  }

  function toggleAllRowsSelection(selected: boolean): void {
    const visibleKeys = filteredRows.map((row) => row.key);
    selectedRowKeys = selected
      ? [...new Set([...selectedRowKeys, ...visibleKeys])]
      : selectedRowKeys.filter((key) => !visibleKeys.includes(key));
  }

  function clearSelection(): void {
    selectedRowKeys = [];
  }

  async function revokeSelected(): Promise<void> {
    if (!canManage || selectedRows.length === 0) return;
    bulkRevoking = true;
    try {
      await onBulkRevoke(selectedRows.map((row) => row.apiKey));
      clearSelection();
      bulkRevokeOpen = false;
    } finally {
      bulkRevoking = false;
    }
  }

  async function copyPrefix(apiKey: ProjectApiKey): Promise<void> {
    if (!navigator.clipboard) {
      toast.error('Clipboard access is unavailable.');
      return;
    }
    try {
      await navigator.clipboard.writeText(apiKey.maskedSecretKey);
      toast.success('Key prefix copied');
    } catch {
      toast.error('Clipboard permission was denied.');
    }
  }
</script>

<div class="flex min-h-0 flex-1 flex-col gap-4">
  {#if rows.length > 0}
    <PageToolbar
      bind:searchValue={query}
      searchPlaceholder="Search API keys"
      searchAriaLabel="Search API keys"
      bind:filtersOpen={showFilters}
      {activeFilterCount}
      showActionsSeparator={false}
      columns={apiKeyColumns}
      bind:visibleColumnIds
      bind:columnOrderIds
      onResetColumns={() => tableRef?.resetColumnSizing?.()}
      bind:rowHeight
    >
      {#snippet leading()}
        <ToolbarScrollTrack>
          <PresetViewTabs
            {views}
            selectedId={preset}
            onSelect={selectPreset}
            label="API key views"
          />
        </ToolbarScrollTrack>
      {/snippet}

      {#snippet primary()}
        <PrimaryAction disabled={!canManage} onclick={onCreate}>
          <Plus class="size-3.5" />
          Create key
        </PrimaryAction>
      {/snippet}
    </PageToolbar>
  {/if}

  {#if selectedRowKeys.length > 0}
    <div
      role="toolbar"
      aria-label="Bulk actions"
      class="flex shrink-0 flex-wrap items-center gap-0.5 whitespace-nowrap rounded-xl border border-border bg-muted/40 p-1 text-foreground"
    >
      <span class="flex items-center gap-1.5 rounded-md bg-muted px-2.5 py-1 text-label font-semibold tabular-nums">
        <Check class="size-3.5 text-primary" />
        {selectedRowKeys.length} selected
      </span>
      <span class="mx-1 h-4 w-px bg-border"></span>
      <Button
        variant="ghost"
        size="sm"
        class="h-7 gap-1.5 rounded-lg text-label hover:bg-destructive/10 hover:text-destructive"
        disabled={!canManage}
        onclick={() => (bulkRevokeOpen = true)}
      >
        <Trash2 class="size-3.5" /> Revoke
      </Button>
      <span class="mx-1 h-4 w-px bg-border"></span>
      <button
        type="button"
        class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        onclick={clearSelection}
        aria-label="Clear selection"
      >
        <X class="size-3.5" />
      </button>
    </div>
  {/if}

  <div class="flex min-h-0 w-full flex-1 flex-col {rows.length === 0 ? 'min-h-[320px]' : ''}">
  <ConsoleLayout
    state={rows.length === 0 || filteredRows.length === 0 ? 'empty' : 'data'}
    hasSidebar={showFilters}
    bind:sidebarOpen={showFilters}
    sidebarEntityLabel="API keys"
  >
    {#snippet sidebar()}
      <FacetedFilterSidebar
        {facets}
        bind:state={facetState}
        hasActiveFilters={activeFilters.length > 0 || preset !== 'all'}
        {activeFilters}
        onRemoveFilter={removeFilter}
        {resetFilters}
      />
    {/snippet}

    {#snippet empty()}
      {#if rows.length === 0}
        <EmptyState
          illustration="api-keys"
          title="No API keys yet"
          description="Create a key to send API requests or traces."
        >
          {#snippet actions()}
            <Button size="sm" disabled={!canManage} onclick={onCreate}>
              <Plus class="size-3.5" />
              Create key
            </Button>
          {/snippet}
        </EmptyState>
      {:else}
        <EmptyState
          illustration="search"
          title="No matching API keys"
          description="Try another view, search term, or filter."
        >
          {#snippet actions()}
            <Button variant="outline" size="sm" onclick={resetFilters}>Clear filters</Button>
          {/snippet}
        </EmptyState>
      {/if}
    {/snippet}

    <EntityDataTable
      bind:this={tableRef}
      rows={filteredRows}
      columns={apiKeyColumns}
      bind:visibleColumnIds
      bind:columnOrderIds
      bind:rowHeight
      {selectedRowKey}
      {selectedRowKeys}
      entityLabel="API keys"
      tablePreferencesKey="api-keys.console.v1"
      showToolbar={false}
      heightMode="fill"
      showFilterToggle={false}
      showColumnsMenu={false}
      showRowHeightMenu={false}
      showSearch={false}
      showDateRange={false}
      showAutoRefresh={false}
      onRowClick={(row) => (selectedRowKey = row.key)}
      onToggleRowSelection={toggleRowSelection}
      onToggleAllRowsSelection={toggleAllRowsSelection}
    >
      {#snippet indexContent()}
        <span class="inline-flex size-5 items-center justify-center rounded-full bg-primary/10 text-primary">
          <KeyRound class="size-3" />
        </span>
      {/snippet}

      {#snippet cellContent(row: ApiKeyConsoleRow, columnId: string)}
        {#if columnId === 'name'}
          <div class="w-full min-w-0">
            <div class="flex min-w-0 items-center gap-2">
              <span class="min-w-0 truncate font-medium text-foreground" title={row.name}>{row.name}</span>
              <Badge variant="outline" class="h-4 shrink-0 rounded-md px-1.5 py-0 text-micro font-medium">
                {row.apiKey.scope === 'org' ? 'Organization' : 'Project'}
              </Badge>
              {#if row.key === newKeyId}
                <Badge variant="success" class="h-4 shrink-0 rounded-md px-1.5 py-0 text-micro font-medium">New</Badge>
              {/if}
            </div>
            <div class="mt-0.5 flex min-w-0 items-center gap-1">
              <code class="min-w-0 truncate font-mono text-label text-muted-foreground" title={row.prefix}>{row.prefix}</code>
              <button
                type="button"
                class="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                onclick={(event) => { event.stopPropagation(); void copyPrefix(row.apiKey); }}
                aria-label={`Copy prefix for ${row.name}`}
              >
                <Copy class="size-3" />
              </button>
            </div>
          </div>
        {:else if columnId === 'limits'}
          {#if row.apiKey.usagePolicies.length === 0}
            <span class="text-label text-muted-foreground">No limits</span>
          {:else}
            <div class="flex w-full min-w-0 max-w-full flex-col gap-1 overflow-hidden">
              {#each row.apiKey.usagePolicies.slice(0, 2) as entry (entry.policy.id)}
                {@const percent = limitUsagePercent(entry)}
                <div class="flex min-w-0 items-center gap-2 text-caption">
                  <span class="min-w-0 flex-1 truncate" title={limitDisplayName(entry)}>
                    {limitDisplayName(entry)}
                  </span>
                  <span class="shrink-0 font-mono text-micro tabular-nums text-muted-foreground">
                    {formatLimitValue(entry.policy.metric, entry.usage.availableValue)} left
                  </span>
                  <Progress value={percent} class="h-1 w-14 shrink-0 rounded-md" />
                </div>
              {/each}
              {#if row.apiKey.usagePolicies.length > 2}
                <span class="text-micro text-muted-foreground">+{row.apiKey.usagePolicies.length - 2} more</span>
              {/if}
            </div>
          {/if}
        {:else if columnId === 'createdBy'}
          <span class="block min-w-0 truncate text-muted-foreground" title={row.createdBy}>{row.createdBy}</span>
        {:else if columnId === 'lastUsedAt'}
          <span class="block min-w-0 truncate text-label text-muted-foreground" title={row.lastUsedAt ? absoluteTime(row.lastUsedAt) : ''}>
            {relativeTime(row.lastUsedAt, 'Never used')}
          </span>
        {:else if columnId === 'createdAt'}
          <span class="block min-w-0 truncate text-label text-muted-foreground" title={absoluteTime(row.createdAt)}>
            {relativeTime(row.createdAt, 'Unknown')}
          </span>
        {/if}
      {/snippet}
    </EntityDataTable>
  </ConsoleLayout>
  </div>
</div>

<Dialog.Root
  open={selectedRow !== null}
  onOpenChange={(open) => {
    if (!open) selectedRowKey = null;
  }}
>
  <Dialog.Content
    showCloseButton={false}
    class="z-(--z-popover) flex h-[min(680px,calc(100dvh-64px))] w-[min(560px,calc(100vw-32px))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
  >
    {#if selectedRow}
    <div class="flex min-h-0 flex-1 flex-col bg-card">
      <header class="flex shrink-0 items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="flex size-8 shrink-0 items-center justify-center rounded-md border border-primary/20 bg-primary/10 text-primary">
              <KeyRound class="size-4" />
            </span>
            <div class="min-w-0">
              <Dialog.Title class="truncate text-body font-semibold text-foreground" title={selectedRow.name}>{selectedRow.name}</Dialog.Title>
              <Dialog.Description class="sr-only">Details, activity, and usage limits for this API key.</Dialog.Description>
              <code class="mt-0.5 block truncate font-mono text-label text-muted-foreground">{selectedRow.prefix}</code>
            </div>
          </div>
        </div>
        <Button variant="ghost" size="icon-sm" class="text-muted-foreground" onclick={() => (selectedRowKey = null)} aria-label="Close API key details">
          <X class="size-4" />
        </Button>
      </header>

      <div class="grid shrink-0 grid-cols-2 gap-x-5 gap-y-3 border-b border-border px-5 py-4 text-caption text-muted-foreground">
        <div>Created by<span class="mt-1 block truncate text-label text-foreground">{selectedRow.createdBy}</span></div>
        <div>Last used<span class="mt-1 block text-label text-foreground" title={selectedRow.lastUsedAt ? absoluteTime(selectedRow.lastUsedAt) : ''}>{relativeTime(selectedRow.lastUsedAt, 'Never used')}</span></div>
        <div>Created<span class="mt-1 block text-label text-foreground" title={absoluteTime(selectedRow.createdAt)}>{relativeTime(selectedRow.createdAt, 'Unknown')}</span></div>
        <div>Limits<span class="mt-1 block text-label text-foreground">{selectedRow.activeLimitCount}/{selectedRow.totalLimitCount} active</span></div>
        <div class="col-span-2">
          Capabilities
          {#if selectedRow.apiKey.capabilities.length === 0}
            <span class="mt-1 block text-label text-foreground">None</span>
          {:else}
            <div class="mt-1.5 flex flex-wrap gap-1">
              {#each selectedRow.apiKey.capabilities as capability}
                <code class="whitespace-nowrap rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-micro text-muted-foreground">{capability}</code>
              {/each}
            </div>
          {/if}
        </div>
      </div>

      <Tabs.Root value="limits" class="flex min-h-0 flex-1 flex-col">
        <div class="shrink-0 border-b border-border px-5">
          <Tabs.List variant="line">
            <Tabs.Trigger value="limits">Limits {selectedRow.totalLimitCount}</Tabs.Trigger>
            <Tabs.Trigger value="activity">Activity</Tabs.Trigger>
            <Tabs.Trigger value="settings">Settings</Tabs.Trigger>
          </Tabs.List>
        </div>

        <Tabs.Content value="limits" class="min-h-0 flex-1 overflow-y-auto p-5">
          <div class="mb-3 flex items-center justify-between gap-3">
            <div>
              <h3 class="text-body font-medium text-foreground">Usage guardrails</h3>
              <p class="mt-0.5 text-caption text-muted-foreground">Hard-block runaway cost, token, or request usage.</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={!canManage}
              onclick={() => {
                const apiKey = selectedRow.apiKey;
                selectedRowKey = null;
                onAddLimit(apiKey);
              }}
            >
              <Plus class="size-3.5" /> Add limit
            </Button>
          </div>
          {#if selectedRow.apiKey.usagePolicies.length === 0}
            <div class="rounded-md border border-dashed border-border px-4 py-8 text-center text-label text-muted-foreground">
              No limits on this key yet.
            </div>
          {:else}
            <div class="grid gap-3">
              {#each selectedRow.apiKey.usagePolicies as entry (entry.policy.id)}
                <LimitEditor
                  {organizationId}
                  keyId={selectedRow.apiKey.id}
                  {entry}
                  canManage={canManage}
                  {onReload}
                  onDelete={() => {
                    const apiKey = selectedRow.apiKey;
                    selectedRowKey = null;
                    onDeleteLimit(apiKey, entry);
                  }}
                />
              {/each}
            </div>
          {/if}
        </Tabs.Content>

        <Tabs.Content value="activity" class="min-h-0 flex-1 overflow-y-auto p-5">
          <div class="rounded-lg border border-border bg-muted/40 p-4">
            <div class="text-body font-medium text-foreground">Latest activity</div>
            <p class="mt-1 text-label text-muted-foreground">
              {selectedRow.lastUsedAt
                ? `Last used ${relativeTime(selectedRow.lastUsedAt, 'recently')}.`
                : 'This key has never been used.'}
            </p>
            <p class="mt-3 text-caption text-muted-foreground">
              Request-level activity will appear here when the backend exposes key-scoped audit events.
            </p>
          </div>
        </Tabs.Content>

        <Tabs.Content value="settings" class="min-h-0 flex-1 overflow-y-auto p-5">
          <div class="space-y-3">
            <Button
              variant="outline"
              class="w-full justify-start"
              disabled={!canManage}
              onclick={() => {
                const apiKey = selectedRow.apiKey;
                selectedRowKey = null;
                onEdit(apiKey);
              }}
            >
              <Pencil class="size-3.5" /> Rename key
            </Button>
            <Button
              variant="outline"
              class="w-full justify-start text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={!canManage}
              onclick={() => {
                const apiKey = selectedRow.apiKey;
                selectedRowKey = null;
                onRevoke(apiKey);
              }}
            >
              <Trash2 class="size-3.5" /> Revoke key
            </Button>
          </div>
        </Tabs.Content>
      </Tabs.Root>
    </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<AlertDialog.Root bind:open={bulkRevokeOpen}>
  <AlertDialog.Content class="z-(--z-popover) rounded-md border-border">
    <AlertDialog.Header>
      <AlertDialog.Title>Revoke {selectedRows.length} API keys?</AlertDialog.Title>
      <AlertDialog.Description>
        Requests using any selected key will fail immediately. This action cannot be undone.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <div class="max-h-48 overflow-y-auto rounded-lg border border-border bg-muted/40 p-3">
      {#each selectedRows as row (row.key)}
        <div class="flex items-center gap-2 py-1 text-label">
          <Check class="size-3.5 text-muted-foreground" />
          <span class="truncate">{row.name}</span>
          <code class="ml-auto shrink-0 font-mono text-caption text-muted-foreground">{row.prefix}</code>
        </div>
      {/each}
    </div>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={bulkRevoking}>Cancel</AlertDialog.Cancel>
      <Button variant="destructive" disabled={bulkRevoking || !canManage} onclick={revokeSelected}>
        {bulkRevoking ? 'Revoking...' : 'Revoke selected'}
      </Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
