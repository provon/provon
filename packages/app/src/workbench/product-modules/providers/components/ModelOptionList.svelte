<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Cpu from '@lucide/svelte/icons/cpu';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { findModelInventoryRow, type ModelInventoryRow } from './models-inventory-view';
  import { formatPrice } from './provider-models-view';

  /**
   * The canonical runnable-model row list shared by the global Available models
   * table and a single provider's detail. Every row hands off to Playground via
   * the ?model= preselect contract; when `onOpenModel` is supplied (Settings
   * overlay) the drill opens in-place instead of navigating.
   */
  let {
    projectSlug,
    options,
    family = 'chat',
    inventoryRows,
    onOpenModel,
    showProviderLabel = true,
    class: className,
  }: {
    projectSlug: string;
    options: readonly GatewayModelOption[];
    family?: 'chat' | 'decision';
    /** Price-resolved inventory rows; the catalog price is an auxiliary reference. */
    inventoryRows?: readonly ModelInventoryRow[];
    /** In-overlay drill-in: open the Playground inside the Settings overlay. */
    onOpenModel?: (model: GatewayModelOption) => void;
    /** The provider is redundant inside a provider detail; hide its label there. */
    showProviderLabel?: boolean;
    class?: string;
  } = $props();

  const readyModels = $derived(options.filter((option) => option.available !== false));

  function playgroundHref(model: GatewayModelOption): string {
    const search = new URLSearchParams({ model: model.value });
    return family === 'decision'
      ? workspaceProjectRoutes.playgroundDecisions(projectSlug, { search })
      : workspaceProjectRoutes.playground(projectSlug, { search });
  }

  /** Auxiliary input/output price per 1M tokens, resolved from the same inventory as provider detail. */
  function priceText(model: GatewayModelOption): string | null {
    if (!inventoryRows) return null;
    const row = findModelInventoryRow(inventoryRows, model.provider, model.value);
    if (!row?.priceModel) return null;
    return `${formatPrice(row.inputPrice)} / ${formatPrice(row.outputPrice)}`;
  }

  function handleOpen(model: GatewayModelOption, event: MouseEvent): void {
    if (!onOpenModel) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenModel(model);
  }
</script>

{#if readyModels.length > 0}
  <div class="divide-y overflow-hidden rounded-2xl border border-border/60 {className}">
    {#each readyModels as model (model.value)}
      <a
        href={playgroundHref(model)}
        class="group flex min-w-0 items-center gap-3 px-3 py-2.5 transition-colors hover:bg-card"
        aria-label={`Try ${model.modelLabel ?? model.value} in Playground`}
        onclick={(event) => handleOpen(model, event)}
      >
        <span
          class="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted dark:border-transparent dark:bg-white"
        >
          {#if model.iconHref}
            <img class="size-4" src={model.iconHref} alt="" aria-hidden="true" />
          {:else}
            <Cpu class="size-4 text-muted-foreground" aria-hidden="true" />
          {/if}
        </span>
        <span class="min-w-0 flex-1">
          <span class="flex min-w-0 items-center gap-2">
            <span class="truncate text-subhead font-medium">
              {model.modelLabel ?? model.value}
            </span>
            {#if showProviderLabel}
              <span class="hidden shrink-0 text-caption text-muted-foreground sm:inline">
                {model.providerLabel}
              </span>
            {/if}
          </span>
          <span class="mt-0.5 block truncate font-mono text-micro text-muted-foreground">
            {model.value}
          </span>
        </span>
        {#if priceText(model)}
          <span
            class="hidden shrink-0 text-caption tabular-nums text-muted-foreground min-[640px]:inline"
            title="Input / output price per 1M tokens. Reference price for entry and trace cost estimation."
          >
            {priceText(model)}
          </span>
        {/if}
        <span
          class="flex shrink-0 items-center gap-1 text-caption font-medium text-muted-foreground transition-colors group-hover:text-foreground"
        >
          <span class="opacity-0 transition-opacity group-hover:opacity-100">Try</span>
          <ChevronRight
            class="size-4 transition-transform group-hover:translate-x-0.5"
            aria-hidden="true"
          />
        </span>
      </a>
    {/each}
  </div>
{/if}
