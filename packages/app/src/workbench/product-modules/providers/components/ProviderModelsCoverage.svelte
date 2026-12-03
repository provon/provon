<script lang="ts">
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import { Button } from '$lib/components/ui/button';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import AddModelSheet from './AddModelSheet.svelte';
  import {
    isModelInventoryAttention,
    modelInventoryCounts,
    type ModelInventoryRow,
  } from './models-inventory-view';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Plus from '@lucide/svelte/icons/plus';

  let {
    provider,
    rows,
    keys,
    models,
    providers,
    projectId,
    projectSlug,
    readyKeyCount,
    managed,
  }: {
    provider: GatewayProviderOption;
    rows: ModelInventoryRow[];
    keys: GatewayProviderKeyManagementRecord[];
    models: ModelPrice[];
    providers: readonly GatewayProviderOption[];
    projectId: string;
    projectSlug: string;
    readyKeyCount: number;
    managed: boolean;
  } = $props();

  let addModelOpen = $state(false);

  const counts = $derived(modelInventoryCounts(rows));
  const attentionRows = $derived(rows.filter(isModelInventoryAttention));
  const visibleAttentionRows = $derived(attentionRows.slice(0, 5));
  const blocked = $derived(!managed && readyKeyCount === 0);
  const modelsHref = $derived(
    workspaceProjectRoutes.models(projectSlug, {
      search: new URLSearchParams({ provider: provider.value }),
    }),
  );

  function attentionReason(row: ModelInventoryRow): string {
    return row.priceModel ? 'Mapping disabled' : 'No price';
  }

  function attentionHref(row: ModelInventoryRow): string {
    return workspaceProjectRoutes.models(projectSlug, {
      search: new URLSearchParams({ provider: provider.value, q: row.modelId }),
    });
  }
</script>

<div id="models" class="space-y-3">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex min-w-0 items-baseline gap-2">
      <h2 class="text-title font-medium">Models</h2>
      {#if !blocked}
        <span class="text-caption tabular-nums text-muted-foreground">
          {counts.catalog} catalog · {counts.routable} routable · {counts.unpriced} unpriced
        </span>
      {/if}
    </div>
    {#if !blocked}
      <div class="flex shrink-0 items-center gap-1">
        <Button
          href={modelsHref}
          variant="ghost"
          size="sm"
          class="h-8 justify-center rounded-full px-3 text-label font-medium text-muted-foreground shadow-none hover:bg-muted/60 hover:text-foreground"
        >
          View all
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-8 justify-center gap-1.5 rounded-full px-3.5 text-label font-medium shadow-none"
          onclick={() => (addModelOpen = true)}
        >
          <Plus class="size-3.5" />
          Add model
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
  {:else if rows.length === 0}
    <p class="rounded-2xl border border-border/60 px-4 py-3 text-label text-muted-foreground">
      No model ids listed yet. Add one to start routing and pricing.
    </p>
  {:else if attentionRows.length === 0}
    <p class="rounded-2xl border border-border/60 px-4 py-3 text-label text-muted-foreground">
      All routed models are priced.
    </p>
  {:else}
    <div class="divide-y overflow-hidden rounded-2xl border border-border/60">
      {#each visibleAttentionRows as row (row.key)}
        <a
          href={attentionHref(row)}
          class="group flex min-w-0 items-center gap-3 px-3 py-2.5 transition-colors hover:bg-card"
        >
          <span class="min-w-0 flex-1 truncate font-mono text-label" title={row.modelId}>
            {row.modelId}
          </span>
          <span class="shrink-0 text-caption text-muted-foreground">{attentionReason(row)}</span>
          <ChevronRight class="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
        </a>
      {/each}
      {#if attentionRows.length > visibleAttentionRows.length}
        <a
          href={modelsHref}
          class="group flex min-w-0 items-center gap-3 px-3 py-2.5 text-label text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
        >
          <span class="min-w-0 flex-1">
            {attentionRows.length - visibleAttentionRows.length} more models need attention
          </span>
          <ChevronRight class="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
        </a>
      {/if}
    </div>
  {/if}
</div>

<AddModelSheet
  open={addModelOpen}
  {projectId}
  {projectSlug}
  {providers}
  {models}
  {keys}
  {rows}
  initialProvider={provider.value}
  lockProvider
  onClose={() => (addModelOpen = false)}
  onSaved={() => (addModelOpen = false)}
/>
