<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import { Button } from '$lib/components/ui/button';
  import type { GatewayModelOption, GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import AddModelsDialog from './AddModelsDialog.svelte';
  import ConfiguredModelsTable from './ConfiguredModelsTable.svelte';
  import {
    modelInventoryCounts,
    selectConfiguredModelRows,
    type ModelInventoryRow,
  } from './models-inventory-view';
  import Plus from '@lucide/svelte/icons/plus';

  let {
    provider,
    rows,
    keys,
    models,
    providers,
    organizationId,
    organizationSlug,
    playgroundProjectSlug = null,
    readyKeyCount,
    managed,
    modelOptions = [],
    onOpenModel,
    onModelsChanged,
  }: {
    provider: GatewayProviderOption;
    rows: ModelInventoryRow[];
    keys: GatewayProviderKeyManagementRecord[];
    models: ModelPrice[];
    providers: readonly GatewayProviderOption[];
    organizationId: string;
    organizationSlug: string;
    /** Project that hosts the Playground; null hides Playground hand-offs. */
    playgroundProjectSlug?: string | null;
    readyKeyCount: number;
    managed: boolean;
    /** Authoritative selection-manifest options for this provider; drives Try/Playground values. */
    modelOptions?: readonly GatewayModelOption[];
    /** In-overlay drill-in: open Playground inside the Settings overlay. */
    onOpenModel?: (model: GatewayModelOption) => void;
    /** Refresh parent inventory after discovery/enable writes. */
    onModelsChanged?: () => void | Promise<void>;
  } = $props();

  let addModelsOpen = $state(false);

  async function handleModelsSaved(): Promise<void> {
    await invalidateAll();
    await onModelsChanged?.();
  }

  const counts = $derived(modelInventoryCounts(rows));
  const blocked = $derived(!managed && readyKeyCount === 0);

  /**
   * Prefer the selection manifest options (canonical `provider/model` values
   * the Playground preselect understands). Fall back to inventory-derived
   * options when a host does not supply the manifest.
   */
  const providerOptions = $derived.by<GatewayModelOption[]>(() => {
    const scoped = modelOptions.filter(
      (option) =>
        option.provider === provider.value ||
        option.value.toLowerCase().startsWith(`${provider.value.toLowerCase()}/`),
    );
    if (scoped.length > 0) return scoped;
    return selectConfiguredModelRows(rows).map(toOption);
  });
  const readyOptions = $derived(providerOptions.filter((option) => option.available !== false));

  function toOption(row: ModelInventoryRow): GatewayModelOption {
    return {
      value: `${row.provider}/${row.modelId}`,
      provider: row.provider,
      providerLabel: row.providerLabel,
      model: row.modelId,
      modelLabel: row.label,
      iconHref: row.providerIconHref,
      category: row.category,
      available: row.status === 'ready',
    };
  }
</script>

<div id="models" class="space-y-3">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex min-w-0 items-baseline gap-2">
      <h2 class="text-title font-medium">Models</h2>
      {#if !blocked && readyOptions.length > 0}
        <span class="text-caption tabular-nums text-muted-foreground">
          {counts.routable} routable · {counts.unpriced} unpriced
        </span>
      {/if}
    </div>
    {#if !blocked}
      <div class="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-8 justify-center gap-1.5 rounded-full px-3.5 text-label font-medium shadow-none"
          onclick={() => (addModelsOpen = true)}
        >
          <Plus class="size-3.5" />
          Add models
        </Button>
      </div>
    {/if}
  </div>

  {#if blocked}
    <EmptyState
      size="compact"
      bordered={false}
      title="Connect a key to route models"
      description="Models and prices appear here once this provider has a ready key."
    />
  {:else if readyOptions.length === 0}
    <p class="rounded-2xl border border-border/60 px-4 py-3 text-label text-muted-foreground">
      No model ids listed yet. Add one to start routing and pricing.
    </p>
  {:else}
    <ConfiguredModelsTable
      {organizationId}
      {organizationSlug}
      {playgroundProjectSlug}
      family="chat"
      options={providerOptions}
      inventoryRows={rows}
      providerKeys={keys}
      {providers}
      {onOpenModel}
      onChanged={handleModelsSaved}
      showHeading={false}
      ariaLabel={`${provider.label} models`}
      showProviderLabel={false}
    />
  {/if}
</div>

{#if addModelsOpen}
  <AddModelsDialog
    {organizationId}
    {organizationSlug}
    {providers}
    {models}
    {rows}
    {keys}
    family="chat"
    providerValue={provider.value}
    onClose={() => (addModelsOpen = false)}
    onSaved={handleModelsSaved}
  />
{/if}
