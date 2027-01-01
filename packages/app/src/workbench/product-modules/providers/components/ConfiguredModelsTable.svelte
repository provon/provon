<script lang="ts">
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import * as Select from '$lib/components/ui/select';
  import ArrowUpDown from '@lucide/svelte/icons/arrow-up-down';
  import type { GatewayModelOption, GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { ModelInventoryRow } from './models-inventory-view';
  import ModelOptionList from './ModelOptionList.svelte';
  import ModelRowActions from './ModelRowActions.svelte';
  import EditModelBindingDialog from './EditModelBindingDialog.svelte';
  import DeleteModelBindingDialog from './DeleteModelBindingDialog.svelte';
  import {
    filterModelOptions,
    MODEL_SORT_OPTIONS,
    sortModelOptions,
    type ModelSortMode,
  } from './model-option-list-view';
  import type { ModelBindingTarget } from './model-row-bindings';
  import { cn } from '$lib/utils';

  type ActiveModelState = {
    option: GatewayModelOption;
    targets: ModelBindingTarget[];
  } | null;

  /**
   * The configured-model list: every runnable model is a direct hand-off into
   * that model's Playground (the ?model= preselect contract). Models that are
   * not currently available are omitted — connection repair lives in the
   * provider cards below. Large catalogs get a filter and a sort control in a
   * sticky band; the list itself flows with the owning page/overlay scroll so
   * there is only one scroll region (no nested scroll chaining). Explicit
   * bindings can be edited or removed per row.
   */
  let {
    organizationId,
    organizationSlug,
    playgroundProjectSlug = null,
    family,
    options,
    inventoryRows,
    providerKeys = [],
    providers = [],
    onOpenModel,
    onChanged,
    heading = 'Available models',
    ariaLabel,
    showHeading = true,
    showProviderLabel = true,
    emptyMessage = 'No available models yet. Connect a provider key below; models then appear here with a direct Playground link.',
  }: {
    organizationId: string;
    organizationSlug: string;
    /** Project that hosts the Playground; null hides Playground hand-offs. */
    playgroundProjectSlug?: string | null;
    family: 'chat' | 'decision';
    options: readonly GatewayModelOption[];
    /** Price-resolved inventory rows; the catalog price is an auxiliary reference. */
    inventoryRows?: readonly ModelInventoryRow[];
    /** All organization keys, used to resolve the binding(s) backing each row. */
    providerKeys?: readonly GatewayProviderKeyManagementRecord[];
    /** Provider catalog options, used to derive the protocol scope for new keys. */
    providers?: readonly GatewayProviderOption[];
    /** In-overlay drill-in: open the Playground inside the Settings overlay. */
    onOpenModel?: (model: GatewayModelOption) => void;
    /** Refetch inventories/manifests after a binding edit or deletion. */
    onChanged?: () => void | Promise<void>;
    /** Heading text for the standalone Models surface. */
    heading?: string;
    ariaLabel?: string;
    /**
     * When embedded under a provider detail header, hide the built-in heading
     * and let the owner render its own title/actions.
     */
    showHeading?: boolean;
    /** The provider label is redundant inside a single-provider detail. */
    showProviderLabel?: boolean;
    emptyMessage?: string;
  } = $props();

  let query = $state('');
  let sortMode = $state<ModelSortMode>('default');
  let editState = $state<ActiveModelState>(null);
  let deleteState = $state<ActiveModelState>(null);
  const readyModels = $derived(options.filter((option) => option.available !== false));
  const filteredModels = $derived(filterModelOptions(readyModels, query));
  const sortedModels = $derived(sortModelOptions(filteredModels, sortMode, inventoryRows));
  const hasQuery = $derived(query.trim().length > 0);
  const activeSortLabel = $derived(
    MODEL_SORT_OPTIONS.find((option) => option.value === sortMode)?.label ?? 'Default order',
  );

  // The filter/sort band sticks to the top of whichever scroll container owns
  // the page (the Settings overlay pane or the Workbench <main>). Track whether
  // it is pinned so the hairline can tighten; the band itself always keeps its
  // blurred background so rows never show through.
  let toolbarRef = $state<HTMLDivElement | null>(null);
  let toolbarStuck = $state(false);

  $effect(() => {
    const band = toolbarRef;
    if (!band || typeof window === 'undefined') return;

    let scrollParent: HTMLElement | null = band.parentElement;
    while (scrollParent && scrollParent !== document.body) {
      const overflowY = getComputedStyle(scrollParent).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll') break;
      scrollParent = scrollParent.parentElement;
    }
    const scrollTarget: EventTarget = scrollParent ?? window;

    const updateStuck = (): void => {
      const bandTop = band.getBoundingClientRect().top;
      const insetTop = scrollParent ? scrollParent.getBoundingClientRect().top : 0;
      toolbarStuck = bandTop <= insetTop + 1;
    };

    updateStuck();
    scrollTarget.addEventListener('scroll', updateStuck, { passive: true });
    window.addEventListener('resize', updateStuck);
    return () => {
      scrollTarget.removeEventListener('scroll', updateStuck);
      window.removeEventListener('resize', updateStuck);
    };
  });

  function openEdit(option: GatewayModelOption, targets: ModelBindingTarget[]): void {
    editState = { option, targets };
  }

  function openDelete(option: GatewayModelOption, targets: ModelBindingTarget[]): void {
    deleteState = { option, targets };
  }

  async function handleMutated(): Promise<void> {
    await onChanged?.();
  }
</script>

<section aria-label={ariaLabel ?? heading}>
  {#if showHeading}
    <div class="flex flex-wrap items-baseline justify-between gap-3">
      <h2 class="text-title font-medium">{heading}</h2>
      <span class="text-caption tabular-nums text-muted-foreground">
        {#if hasQuery}
          {filteredModels.length} of {readyModels.length} available
        {:else}
          {readyModels.length} available
        {/if}
      </span>
    </div>
  {/if}

  {#if readyModels.length === 0}
    <p class="{showHeading ? 'mt-2' : ''} rounded-2xl border border-border/60 px-4 py-3 text-label text-muted-foreground">
      {emptyMessage}
    </p>
  {:else}
    <!-- The wrapper spans the toolbar and the list so the sticky band can
         travel for the whole catalog instead of only its own height. -->
    <div class="relative {showHeading ? 'mt-2' : ''}">
      <div bind:this={toolbarRef} class="sticky top-0 z-20">
        <div
          class={cn(
            'flex flex-wrap items-center gap-2 border-b border-transparent bg-card/90 py-1.5 backdrop-blur-md',
            toolbarStuck && 'border-border/70',
          )}
        >
          <SearchInput
            bind:value={query}
            size="sm"
            placeholder="Filter models by name, id, or provider"
            aria-label="Filter available models"
            containerClass="w-full max-w-sm"
          />
          {#if !showHeading && hasQuery}
            <span class="text-caption tabular-nums text-muted-foreground">
              {filteredModels.length} of {readyModels.length}
            </span>
          {/if}
          <Select.Root type="single" value={sortMode} onValueChange={(value) => value && (sortMode = value as ModelSortMode)}>
            <Select.Trigger
              size="sm"
              class="ml-auto w-auto gap-1.5 rounded-full px-3 text-label font-medium shadow-none"
              aria-label="Sort models"
            >
              <ArrowUpDown class="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span class="hidden sm:inline">{activeSortLabel}</span>
              <span class="sm:hidden">Sort</span>
            </Select.Trigger>
            <Select.Content align="end">
              {#each MODEL_SORT_OPTIONS as option (option.value)}
                <Select.Item value={option.value}>{option.label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      </div>

      {#if filteredModels.length === 0}
        <p class="mt-2 rounded-2xl border border-border/60 px-4 py-6 text-center text-label text-muted-foreground">
          No models match “{query.trim()}”.
        </p>
      {:else}
        <ModelOptionList
          {playgroundProjectSlug}
          {family}
          options={sortedModels}
          {inventoryRows}
          {onOpenModel}
          {showProviderLabel}
          class="mt-2"
        >
          {#snippet rowActions(option)}
            <ModelRowActions
              {option}
              {providerKeys}
              onEdit={(targets) => openEdit(option, targets)}
              onDelete={(targets) => openDelete(option, targets)}
            />
          {/snippet}
        </ModelOptionList>
      {/if}
    </div>
  {/if}
</section>

{#if editState}
  <EditModelBindingDialog
    {organizationId}
    {organizationSlug}
    option={editState.option}
    targets={editState.targets}
    keys={providerKeys}
    {providers}
    rows={inventoryRows ?? []}
    {family}
    onClose={() => (editState = null)}
    onSaved={handleMutated}
  />
{/if}

{#if deleteState}
  <DeleteModelBindingDialog
    {organizationId}
    modelLabel={deleteState.option.value}
    targets={deleteState.targets}
    onClose={() => (deleteState = null)}
    onDeleted={handleMutated}
  />
{/if}
