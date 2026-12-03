<script lang="ts">
  import { page } from '$app/state';
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import { Button } from '$lib/components/ui/button';
  import PresetViewTabs, {
    type PresetView,
  } from '$lib/components/data-views/PresetViewTabs.svelte';
  import PrimaryAction from '$lib/components/shell/PrimaryAction.svelte';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import * as Select from '$lib/components/ui/select';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import type { GatewayProviderCatalog, GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import Plus from '@lucide/svelte/icons/plus';
  import Route from '@lucide/svelte/icons/route';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import Boxes from '@lucide/svelte/icons/boxes';
  import ModelInventoryList from '../../../../components/ModelInventoryList.svelte';
  import AddModelSheet from '../../../../components/AddModelSheet.svelte';
  import {
    buildModelInventory,
    filterModelInventoryRows,
    groupModelInventoryRows,
    modelInventoryCounts,
    modelInventoryProviderOptions,
    type ModelInventoryView,
  } from '../../../../components/models-inventory-view';

  let { data } = $props<{
    data: {
      projectId: string;
      projectSlug: string;
      providerCatalog: GatewayProviderCatalog;
      providerKeys: { keys: GatewayProviderKeyManagementRecord[] };
      models: ModelPrice[];
    };
  }>();

  let search = $state('');
  let providerFilter = $state('all');
  // An explicit view wins; otherwise a project without routable models lands on
  // All models so the catalog is visible before a provider is connected.
  let pickedView = $state<ModelInventoryView | null>(null);
  let addModelOpen = $state(false);
  let lastUrlKey = '';

  const providers: GatewayProviderOption[] = $derived(data.providerCatalog.providers);
  const rows = $derived(
    buildModelInventory({
      providers,
      models: data.models,
      providerKeys: data.providerKeys.keys,
    }),
  );
  const counts = $derived(modelInventoryCounts(rows));
  const view = $derived<ModelInventoryView>(
    pickedView ?? (counts.routable > 0 ? 'routable' : 'all'),
  );
  const viewRows = $derived(
    filterModelInventoryRows({ rows, search: '', providerFilter: 'all', view }),
  );
  const providerOptions = $derived(modelInventoryProviderOptions(viewRows));
  const filteredRows = $derived(
    filterModelInventoryRows({ rows, search, providerFilter, view }),
  );
  const groupedRows = $derived(groupModelInventoryRows(filteredRows));
  const providerFilterLabel = $derived(
    providerOptions.find((option) => option.value === providerFilter)?.label ?? 'All providers',
  );
  const viewTabs = $derived<PresetView[]>([
    { id: 'routable', label: 'Routable', icon: Route, count: counts.routable },
    { id: 'attention', label: 'Needs attention', icon: TriangleAlert, count: counts.attention },
    { id: 'all', label: 'All models', icon: Boxes, count: counts.total },
  ]);
  const hasFilters = $derived(search.trim().length > 0 || providerFilter !== 'all');
  const providersHref = $derived(workspaceProjectRoutes.providers(data.projectSlug));

  $effect(() => {
    const urlKey = page.url.searchParams.toString();
    if (urlKey === lastUrlKey) return;
    lastUrlKey = urlKey;
    const requestedProvider = page.url.searchParams.get('provider');
    providerFilter = requestedProvider ?? 'all';
    const requestedSearch = page.url.searchParams.get('q');
    if (requestedSearch !== null) search = requestedSearch;
    const requestedView = page.url.searchParams.get('view');
    pickedView =
      requestedView === 'all' || requestedView === 'attention' || requestedView === 'routable'
        ? requestedView
        : null;
  });

  $effect(() => {
    if (providerFilter === 'all') return;
    if (providerOptions.some((option) => option.value === providerFilter)) return;
    providerFilter = 'all';
  });

  function clearFilters(): void {
    search = '';
    providerFilter = 'all';
  }
</script>

<svelte:head>
  <title>Models · Provon</title>
</svelte:head>

<div class="flex flex-col gap-6 {counts.total === 0 ? 'min-h-0 flex-1' : ''}">
  <h1 class="sr-only">Models</h1>

  {#if counts.total > 0}
    <div class="flex min-h-10 flex-wrap items-center gap-3">
      <div class="-ml-1 flex min-w-0 items-center overflow-x-auto">
        <PresetViewTabs
          views={viewTabs}
          selectedId={view}
          onSelect={(id) => (pickedView = id as ModelInventoryView)}
          label="Model view"
        />
      </div>

      <div class="flex w-full items-center justify-end gap-2 sm:ml-auto sm:w-auto">
        <div class="min-w-0 flex-1 sm:w-64 sm:flex-none">
          <SearchInput
            bind:value={search}
            placeholder="Search models"
            size="sm"
            aria-label="Search models"
          />
        </div>
        <Select.Root
          type="single"
          value={providerFilter}
          onValueChange={(value: string) => (providerFilter = value)}
        >
          <Select.Trigger class="!h-8 w-auto min-w-36 max-w-48 justify-between rounded-full px-3.5 text-label shadow-none">
            {providerFilterLabel}
          </Select.Trigger>
          <Select.Content class="max-h-64">
            <Select.Item value="all" class="text-label">All providers</Select.Item>
            {#each providerOptions as option (option.value)}
              <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>

        <PrimaryAction class="shrink-0" onclick={() => (addModelOpen = true)}>
          <Plus class="size-3.5" />
          Add model
        </PrimaryAction>
      </div>
    </div>
  {/if}

  {#if counts.total === 0}
    <EmptyState
      illustration="routing"
      title="No models yet"
      description="Connect a provider to load its catalog, or add a custom model."
    >
      {#snippet actions()}
        <div class="flex flex-wrap items-center justify-center gap-2">
          <Button href={providersHref} variant="outline" size="sm">Connect a provider</Button>
          <Button variant="ghost" size="sm" onclick={() => (addModelOpen = true)}>
            Add custom model
          </Button>
        </div>
      {/snippet}
    </EmptyState>
  {:else if filteredRows.length === 0}
    {#if hasFilters}
      <EmptyState
        illustration="search"
        title="No models found"
        description="Try a different search or provider."
      >
        {#snippet actions()}
          <div class="flex flex-wrap items-center justify-center gap-2">
            {#if view !== 'all'}
              <Button variant="outline" size="sm" onclick={() => (pickedView = 'all')}>
                Search all models
              </Button>
            {/if}
            <Button variant="ghost" size="sm" onclick={clearFilters}>Clear filters</Button>
          </div>
        {/snippet}
      </EmptyState>
    {:else if view === 'routable'}
      <EmptyState
        illustration="routing"
        title="No routable models yet"
        description="Connect a provider with a ready key to route models through this project."
      >
        {#snippet actions()}
          <div class="flex flex-wrap items-center justify-center gap-2">
            <Button href={providersHref} variant="outline" size="sm">Connect a provider</Button>
            <Button variant="ghost" size="sm" onclick={() => (pickedView = 'all')}>
              Browse all models
            </Button>
          </div>
        {/snippet}
      </EmptyState>
    {:else if view === 'attention'}
      <EmptyState
        title="Nothing needs attention"
        description="Routable models are priced and their mappings are enabled."
      />
    {/if}
  {:else}
    <ModelInventoryList
      groups={groupedRows}
      projectId={data.projectId}
      projectSlug={data.projectSlug}
    />
  {/if}
</div>

<AddModelSheet
  open={addModelOpen}
  projectId={data.projectId}
  projectSlug={data.projectSlug}
  {providers}
  models={data.models}
  keys={data.providerKeys.keys}
  {rows}
  initialProvider={providerFilter === 'all' ? null : providerFilter}
  onClose={() => (addModelOpen = false)}
  onSaved={() => (addModelOpen = false)}
/>
