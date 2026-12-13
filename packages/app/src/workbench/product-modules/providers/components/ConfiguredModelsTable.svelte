<script lang="ts">
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import type { ModelInventoryRow } from './models-inventory-view';
  import ModelOptionList from './ModelOptionList.svelte';

  /**
   * The configured-model list: every runnable model is a direct hand-off into
   * that model's Playground (the ?model= preselect contract). Models that are
   * not currently available are omitted — connection repair lives in the
   * provider cards below.
   */
  let {
    projectSlug,
    family,
    options,
    inventoryRows,
    onOpenModel,
  }: {
    projectSlug: string;
    family: 'chat' | 'decision';
    options: readonly GatewayModelOption[];
    /** Price-resolved inventory rows; the catalog price is an auxiliary reference. */
    inventoryRows?: readonly ModelInventoryRow[];
    /** In-overlay drill-in: open the Playground inside the Settings overlay. */
    onOpenModel?: (model: GatewayModelOption) => void;
  } = $props();

  const readyModels = $derived(options.filter((option) => option.available !== false));
</script>

<section aria-label="Available models">
  <div class="flex items-baseline justify-between gap-3">
    <h2 class="text-title font-medium">Available models</h2>
    <span class="text-caption tabular-nums text-muted-foreground">{readyModels.length} available</span>
  </div>

  {#if readyModels.length === 0}
    <p class="mt-2 rounded-2xl border border-border/60 px-4 py-3 text-label text-muted-foreground">
      No available models yet. Connect a provider key below; models then appear here with a direct
      Playground link.
    </p>
  {:else}
    <ModelOptionList
      {projectSlug}
      {family}
      {options}
      {inventoryRows}
      {onOpenModel}
      class="mt-2"
    />
  {/if}
</section>
