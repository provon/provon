<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { apiClient } from '$lib/api/browser-client';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import type { GatewayModelCategory } from '$lib/gateway/provider-catalog';
  import type { ModelInventoryGroup, ModelInventoryRow } from './models-inventory-view';
  import {
    baseModelPriceId,
    defaultTier,
    editablePriceKeys,
    formatPrice,
    modelPriceId,
    pricePerMillionValue,
  } from './provider-models-view';
  import { modelPriceFormInput } from './provider-model-price-input';
  import {
    createModelPrice,
    deleteModelPrice,
    resetModelPrice,
    updateModelPrice,
  } from '../client/model-pricing';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { cn } from '$lib/utils';
  import { toast } from 'svelte-sonner';

  let {
    groups,
    projectId,
    projectSlug,
  }: {
    groups: ModelInventoryGroup[];
    projectId: string;
    projectSlug: string;
  } = $props();

  let expandedKeys = $state<Set<string>>(new Set());
  let pendingAction = $state<string | null>(null);

  const categoryLabels: Record<GatewayModelCategory, string> = {
    text: 'Text model',
    image: 'Image model',
    embeddings: 'Embeddings',
    audio: 'Audio model',
    video: 'Video model',
    rerank: 'Rerank model',
    moderation: 'Moderation',
    classification: 'Classification',
    ocr: 'OCR',
    document: 'Document',
    asr: 'Speech to text',
    segmentation: 'Segmentation',
    detection: 'Detection',
    forecasting: 'Forecasting',
    tts: 'Text to speech',
    decision: 'Decision',
  };

  function toggleRow(key: string): void {
    const next = new Set(expandedKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    expandedKeys = next;
  }

  function secondaryText(row: ModelInventoryRow): { text: string; mono: boolean } {
    if (row.label !== row.modelId) return { text: row.modelId, mono: true };
    if (row.category) return { text: categoryLabels[row.category], mono: false };
    return { text: 'Custom model', mono: false };
  }

  function rowStatus(row: ModelInventoryRow): { label: string; warning: boolean } | null {
    if (row.status === 'ready') return null;
    // Needs key is the normal pre-connection state of a catalog row, not an
    // actionable gap; only a disabled mapping is an exception worth flagging.
    if (row.status === 'needs_key') return { label: 'Needs key', warning: false };
    if (row.bindingState === 'disabled') return { label: 'Mapping disabled', warning: true };
    return { label: 'Not routed', warning: false };
  }

  function priceSourceLabel(row: ModelInventoryRow): string | null {
    if (row.priceModel?.source === 'project_override') return 'Override';
    if (row.priceModel?.source === 'project_custom') return 'Custom';
    return null;
  }

  function priceSummary(row: ModelInventoryRow): string | null {
    if (!row.priceModel) return null;
    const parts: string[] = [];
    if (row.inputPrice !== null) parts.push(`In ${formatPrice(row.inputPrice)}`);
    if (row.outputPrice !== null) parts.push(`Out ${formatPrice(row.outputPrice)}`);
    return parts.length > 0 ? parts.join(' · ') : 'Priced';
  }

  function priceCaption(row: ModelInventoryRow): string {
    const source = priceSourceLabel(row);
    return source ? `per 1M tokens · ${source}` : 'per 1M tokens';
  }

  function mobilePrice(row: ModelInventoryRow): string | null {
    if (row.status === 'ready' && !row.priceModel) return 'Unpriced';
    if (!row.priceModel) return null;
    if (row.inputPrice !== null && row.outputPrice !== null) {
      return `${formatPrice(row.inputPrice)} / ${formatPrice(row.outputPrice)}`;
    }
    return priceSummary(row);
  }

  function rowAriaLabel(row: ModelInventoryRow): string {
    const secondary = secondaryText(row);
    const status = rowStatus(row);
    const price =
      row.status === 'ready' && !row.priceModel ? 'Unpriced' : priceSummary(row);
    const priceLabel = price && price !== 'Unpriced' ? `${price} per 1M tokens` : price;
    return [
      row.label,
      row.providerLabel,
      secondary.text,
      status?.label,
      priceLabel,
      priceSourceLabel(row),
    ]
      .filter(Boolean)
      .join(', ');
  }

  function providerHref(provider: string): string {
    return `${workspaceProjectRoutes.providerDetail(projectSlug, provider)}#keys`;
  }

  function editorFormId(row: ModelInventoryRow): string {
    return `model-price-${row.key.replace(/[^a-z0-9_-]+/gi, '-')}`;
  }

  function editorPanelId(row: ModelInventoryRow): string {
    return `model-price-panel-${row.key.replace(/[^a-z0-9_-]+/gi, '-')}`;
  }

  async function handleSave(
    event: SubmitEvent & { currentTarget: HTMLFormElement },
    row: ModelInventoryRow,
  ): Promise<void> {
    event.preventDefault();
    if (pendingAction) return;
    pendingAction = `save:${row.key}`;
    try {
      const { modelPriceId: id, input } = modelPriceFormInput(
        new FormData(event.currentTarget),
      );
      const client = apiClient.withProject(projectId);
      await (id ? updateModelPrice(client, id, input) : createModelPrice(client, input));
      await invalidateAll();
      toast.success(id ? 'Model price updated' : 'Model priced');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save model price');
    } finally {
      pendingAction = null;
    }
  }

  async function handleReset(row: ModelInventoryRow): Promise<void> {
    const id = row.priceModel ? modelPriceId(row.priceModel) : '';
    if (!id || pendingAction) return;
    pendingAction = `reset:${row.key}`;
    try {
      await resetModelPrice(apiClient.withProject(projectId), id);
      await invalidateAll();
      toast.success('Price reset to default');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not reset model price');
    } finally {
      pendingAction = null;
    }
  }

  async function handleDelete(row: ModelInventoryRow): Promise<void> {
    const id = row.priceModel ? modelPriceId(row.priceModel) : '';
    if (!id || pendingAction) return;
    pendingAction = `delete:${row.key}`;
    try {
      await deleteModelPrice(apiClient.withProject(projectId), id);
      await invalidateAll();
      toast.success('Custom model removed');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not remove custom model');
    } finally {
      pendingAction = null;
    }
  }
</script>

<div class="space-y-7">
  {#each groups as group (group.provider)}
    <section>
      <a
        href={providerHref(group.provider)}
        class="group mb-2 flex min-w-0 items-center gap-2 rounded-lg px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
        aria-label={`${group.providerLabel}, ${group.rows.length} ${group.rows.length === 1 ? 'model' : 'models'} — manage routing`}
        title={`Manage ${group.providerLabel} routing`}
      >
        <span class="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted dark:bg-white">
          <img
            src={group.providerIconHref}
            alt=""
            aria-hidden="true"
            class="size-4 object-contain"
          />
        </span>
        <h2 class="truncate text-title font-medium">{group.providerLabel}</h2>
        <span class="shrink-0 text-caption tabular-nums text-muted-foreground">
          {group.rows.length}
          {group.rows.length === 1 ? 'model' : 'models'}
        </span>
        <ChevronRight class="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </a>

      <div class="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/60">
        {#each group.rows as row (row.key)}
          {@const expanded = expandedKeys.has(row.key)}
          {@const status = rowStatus(row)}
          {@const secondary = secondaryText(row)}
          {@const price = priceSummary(row)}
          {@const compactPrice = mobilePrice(row)}
          {@const tier = row.priceModel ? defaultTier(row.priceModel) : undefined}
          <div class={cn('transition-colors', expanded && 'bg-card')}>
            <button
              type="button"
              class="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-left outline-none transition-colors hover:bg-card focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring/30"
              aria-label={rowAriaLabel(row)}
              aria-expanded={expanded}
              aria-controls={editorPanelId(row)}
              onclick={() => toggleRow(row.key)}
            >
              <span class="min-w-0 flex-1">
                <span class="block truncate text-subhead font-medium">{row.label}</span>
                <span class="mt-0.5 flex min-w-0 items-center gap-1.5 text-label text-muted-foreground">
                  <span class={cn('truncate', secondary.mono && 'font-mono')}>{secondary.text}</span>
                  {#if status}
                    <span class="shrink-0" aria-hidden="true">·</span>
                    <span
                      class={cn('shrink-0', status.warning && 'text-warning')}
                      title={row.statusDescription}
                    >
                      {status.label}
                    </span>
                  {/if}
                  {#if compactPrice}
                    <span class="shrink-0 sm:hidden" aria-hidden="true">·</span>
                    <span class={cn('shrink-0 tabular-nums sm:hidden', row.status === 'ready' && !row.priceModel && 'text-warning')}>
                      {compactPrice}
                    </span>
                  {/if}
                </span>
              </span>

              <span class="hidden shrink-0 text-right sm:block">
                {#if row.status === 'ready' && !row.priceModel}
                  <span class="text-label font-medium text-warning" title="Open to set a price">Unpriced</span>
                {:else if price}
                  <span class="block text-label tabular-nums text-muted-foreground">{price}</span>
                  <span class="block text-micro text-muted-foreground">{priceCaption(row)}</span>
                {/if}
              </span>

              <ChevronRight
                class={cn(
                  'size-4 shrink-0 text-muted-foreground transition-transform duration-150',
                  expanded && 'rotate-90',
                )}
              />
            </button>

            {#if expanded}
              <div id={editorPanelId(row)} class="bg-muted/30 px-3 pb-3 pt-1">
                <form
                  id={editorFormId(row)}
                  method="POST"
                  onsubmit={(event) => handleSave(event, row)}
                  class="space-y-4"
                >
                  <input type="hidden" name="modelPriceId" value={row.priceModel ? modelPriceId(row.priceModel) : ''} />
                  <input
                    type="hidden"
                    name="baseModelPriceId"
                    value={row.priceModel
                      ? baseModelPriceId(row.priceModel) ||
                        (row.priceModel.source === 'default' ? row.priceModel.id : '')
                      : ''}
                  />
                  <input
                    type="hidden"
                    name="providerId"
                    value={row.priceModel
                      ? row.priceModel.source === 'default'
                        ? ''
                        : (row.priceModel.providerId ?? '')
                      : row.priceProviderId}
                  />
                  <input type="hidden" name="modelId" value={row.modelId} />
                  <input type="hidden" name="tierId" value={tier?.id ?? 'default'} />
                  <input type="hidden" name="tierName" value={tier?.name ?? 'Standard'} />

                  <div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <p class="text-subhead font-medium">Price</p>
                      <p class="text-caption text-muted-foreground">USD per 1M tokens</p>
                    </div>
                    <div class="flex items-center gap-2">
                      {#if row.priceModel?.source === 'project_override'}
                        <Button
                          type="button"
                          variant="outline"
                          class="h-8 rounded-full px-3 text-label font-medium shadow-none"
                          disabled={pendingAction !== null}
                          onclick={() => void handleReset(row)}
                        >
                          Reset
                        </Button>
                      {/if}
                      {#if row.priceModel?.source === 'project_custom'}
                        <Button
                          type="button"
                          variant="ghost"
                          class="h-8 rounded-full px-3 text-label font-medium text-destructive hover:bg-destructive/10 hover:text-destructive"
                          disabled={pendingAction !== null}
                          onclick={() => void handleDelete(row)}
                        >
                          Delete
                        </Button>
                      {/if}
                      <Button
                        type="submit"
                        disabled={pendingAction !== null}
                        aria-busy={pendingAction === `save:${row.key}`}
                        class="h-8 rounded-full px-4 text-label font-medium shadow-none"
                      >
                        Save
                      </Button>
                    </div>
                  </div>

                  <div class="grid gap-2 sm:grid-cols-2">
                    {#each editablePriceKeys.filter(([key]) => key === 'input' || key === 'output') as [key, label] (key)}
                      <div class="space-y-1.5">
                        <label for="{editorFormId(row)}-{key}" class="text-label font-medium">{label}</label>
                        <Input
                          id="{editorFormId(row)}-{key}"
                          name="price_{key}"
                          type="number"
                          min="0"
                          step="0.000001"
                          value={row.priceModel ? pricePerMillionValue(row.priceModel, key) : ''}
                          class="h-8 rounded-md text-label shadow-none"
                          placeholder="$ / 1M"
                        />
                      </div>
                    {/each}
                  </div>

                  <details class="group/prices">
                    <summary class="flex w-max cursor-pointer list-none items-center gap-1 text-label font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
                      <ChevronDown class="size-3.5 transition-transform group-open/prices:rotate-180" />
                      Cache and reasoning prices
                    </summary>
                    <div class="mt-2 grid gap-2 sm:grid-cols-3">
                      {#each editablePriceKeys.filter(([key]) => !['input', 'output'].includes(key)) as [key, label] (key)}
                        <div class="space-y-1.5">
                          <label for="{editorFormId(row)}-{key}" class="text-label font-medium">{label}</label>
                          <Input
                            id="{editorFormId(row)}-{key}"
                            name="price_{key}"
                            type="number"
                            min="0"
                            step="0.000001"
                            value={row.priceModel ? pricePerMillionValue(row.priceModel, key) : ''}
                            class="h-8 rounded-md text-label shadow-none"
                            placeholder="$ / 1M"
                          />
                        </div>
                      {/each}
                    </div>
                  </details>

                  <div class="flex justify-end">
                    <Button
                      href={providerHref(row.provider)}
                      variant="ghost"
                      class="h-8 rounded-full px-3 text-label font-medium text-muted-foreground shadow-none hover:text-foreground"
                    >
                      Manage routing
                    </Button>
                  </div>
                </form>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </section>
  {/each}
</div>
