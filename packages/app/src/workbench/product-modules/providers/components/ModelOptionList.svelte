<script lang="ts">
  import type { Snippet } from 'svelte';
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
   * overlay) the drill opens in-place instead of navigating. Without a
   * Playground project the row stays informational.
   */
  let {
    playgroundProjectSlug = null,
    options,
    family = 'chat',
    inventoryRows,
    onOpenModel,
    showProviderLabel = true,
    rowActions,
    class: className,
  }: {
    playgroundProjectSlug?: string | null;
    options: readonly GatewayModelOption[];
    family?: 'chat' | 'decision';
    /** Price-resolved inventory rows; the catalog price is an auxiliary reference. */
    inventoryRows?: readonly ModelInventoryRow[];
    /** In-overlay drill-in: open the Playground inside the Settings overlay. */
    onOpenModel?: (model: GatewayModelOption) => void;
    /** The provider is redundant inside a provider detail; hide its label there. */
    showProviderLabel?: boolean;
    /** Optional per-row management actions (edit/delete), rendered outside the Playground link. */
    rowActions?: Snippet<[GatewayModelOption]>;
    class?: string;
  } = $props();

  const readyModels = $derived(options.filter((option) => option.available !== false));

  function playgroundHref(model: GatewayModelOption): string | null {
    if (!playgroundProjectSlug) return null;
    const search = new URLSearchParams({ model: model.value });
    return family === 'decision'
      ? workspaceProjectRoutes.playgroundDecisions(playgroundProjectSlug, { search })
      : workspaceProjectRoutes.playground(playgroundProjectSlug, { search });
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
  <div
    class="divide-y overflow-hidden rounded-2xl border border-border/60 {className}"
  >
    {#each readyModels as model (model.value)}
      {@const href = playgroundHref(model)}
      <div
        class="group relative flex min-w-0 items-center gap-3 px-3 py-2.5 transition-colors hover:bg-card focus-within:bg-card"
      >
        <!-- Stretched link: the whole row navigates, while the action buttons
             above it (z-10) stay independently clickable. -->
        {#if href}
          <a
            href={href}
            class="absolute inset-0 z-0 rounded-lg outline-none focus-visible:z-20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
            aria-label={`Try ${model.modelLabel ?? model.value} in Playground`}
            onclick={(event) => handleOpen(model, event)}
          ></a>
        {/if}

        <span
          class="pointer-events-none flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted dark:border-transparent dark:bg-white"
        >
          {#if model.iconHref}
            <img class="size-4" src={model.iconHref} alt="" aria-hidden="true" />
          {:else}
            <Cpu class="size-4 text-muted-foreground" aria-hidden="true" />
          {/if}
        </span>

        <span class="pointer-events-none min-w-0 flex-1">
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
          <span class="mt-0.5 flex min-w-0 items-center gap-2">
            <span class="truncate font-mono text-micro text-muted-foreground">
              {model.value}
            </span>
            {#if priceText(model)}
              <span
                class="hidden shrink-0 items-center gap-1.5 text-micro tabular-nums text-muted-foreground min-[640px]:inline-flex"
                title="Input / output price per 1M tokens. Reference price for entry and trace cost estimation."
              >
                <span aria-hidden="true" class="text-muted-foreground">·</span>
                {priceText(model)}
              </span>
            {/if}
          </span>
        </span>

        <div class="flex shrink-0 items-center gap-1">
          {#if rowActions}
            {@render rowActions(model)}
          {/if}
          {#if href}
            <ChevronRight
              class="size-4 shrink-0 text-muted-foreground transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-foreground"
              aria-hidden="true"
            />
          {/if}
        </div>
      </div>
    {/each}
  </div>
{/if}
