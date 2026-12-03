<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { apiClient } from '$lib/api/browser-client';
  import * as Sheet from '$lib/components/ui/sheet';
  import { Button } from '$lib/components/ui/button';
  import { Checkbox } from '$lib/components/ui/checkbox';
  import { Input } from '$lib/components/ui/input';
  import * as Select from '$lib/components/ui/select';
  import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import {
    filterGatewayModelPricesForProvider,
  } from '@provon/gateway/models/filters';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import { targetBelongsToProviderGroup } from '$lib/gateway/provider-target-grouping';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { toast } from 'svelte-sonner';
  import { createModelPrice } from '../client/model-pricing';
  import { upsertGatewayProviderKeyModelBinding } from '$lib/api/gateway';
  import {
    catalogModelFor,
    findModelInventoryRow,
    modelBindingKey,
    type ModelInventoryRow,
  } from './models-inventory-view';
  import {
    editablePriceKeys,
    formatPrice,
    getPriceValue,
    providerKeyReady,
  } from './provider-models-view';

  let {
    open,
    projectId,
    projectSlug,
    providers,
    models,
    keys,
    rows,
    initialProvider = null,
    lockProvider = false,
    onClose,
    onSaved,
  }: {
    open: boolean;
    projectId: string;
    projectSlug: string;
    providers: readonly GatewayProviderOption[];
    models: readonly ModelPrice[];
    keys: readonly GatewayProviderKeyManagementRecord[];
    rows: readonly ModelInventoryRow[];
    initialProvider?: string | null;
    lockProvider?: boolean;
    onClose: () => void;
    onSaved: () => void;
  } = $props();

  let providerValue = $state('');
  let modelId = $state('');
  let prefilledModelId = '';
  let upstreamModelId = $state('');
  let inputPrice = $state('');
  let outputPrice = $state('');
  let cacheReadPrice = $state('');
  let cacheWritePrice = $state('');
  let reasoningPrice = $state('');
  let selectedKeyIds = $state<string[]>([]);
  let routingTouched = $state(false);
  let suggestionsDismissed = $state(false);
  let submitting = $state(false);
  let error = $state<string | null>(null);
  let wasOpen = false;

  const provider = $derived(providers.find((option) => option.value === providerValue) ?? null);
  const providerKeys = $derived(
    keys.filter((key) => targetBelongsToProviderGroup(providerValue, key)),
  );
  const readyKeys = $derived(providerKeys.filter(providerKeyReady));
  const allModeKeys = $derived(
    readyKeys.filter((key) => key.modelBindings.length === 0),
  );
  const specificKeys = $derived(
    readyKeys.filter((key) => key.modelBindings.length > 0),
  );
  const trimmedModelId = $derived(modelId.trim());
  const catalogEntry = $derived(
    trimmedModelId ? catalogModelFor(provider ?? undefined, trimmedModelId) : null,
  );
  const existingRow = $derived(
    providerValue && trimmedModelId
      ? findModelInventoryRow(rows, providerValue, trimmedModelId)
      : null,
  );
  const catalogDefaultPrice = $derived.by(() => {
    if (!provider || !trimmedModelId) return null;
    const target = modelBindingKey(provider.value, trimmedModelId);
    return (
      filterGatewayModelPricesForProvider(provider.value, models).find(
        (price) =>
          price.source === 'default' &&
          modelBindingKey(provider.value, price.modelId) === target,
      ) ?? null
    );
  });
  const existingCustomized = $derived(
    Boolean(existingRow?.priceModel && existingRow.priceModel.source !== 'default'),
  );
  const routingMode = $derived<'managed' | 'needs-key' | 'automatic' | 'explicit'>(
    provider?.managed
      ? 'managed'
      : readyKeys.length === 0
        ? 'needs-key'
        : allModeKeys.length > 0
          ? 'automatic'
          : 'explicit',
  );
  const unboundSpecificKeys = $derived(
    trimmedModelId
      ? specificKeys.filter((key) => !keyBindsModel(key, trimmedModelId))
      : specificKeys,
  );
  const pricesProvided = $derived(
    [inputPrice, outputPrice, cacheReadPrice, cacheWritePrice, reasoningPrice].some(
      (value) => value.trim() !== '',
    ),
  );
  const routingWillApply = $derived(
    routingMode === 'explicit' &&
      unboundSpecificKeys.some((key) => selectedKeyIds.includes(key.id)),
  );
  const canCreatePrice = $derived(pricesProvided && !existingCustomized);
  const canSubmit = $derived(
    Boolean(provider && trimmedModelId) && !submitting && (canCreatePrice || routingWillApply),
  );
  const suggestions = $derived.by(() => {
    if (!provider || !trimmedModelId) return [];
    const query = trimmedModelId.toLowerCase();
    const entries: Array<{ id: string; label: string }> = [
      ...provider.models.map((model) => ({
        id: modelBindingKey(provider.value, model.id),
        label: model.label,
      })),
      ...rows
        .filter((row) => row.provider === provider.value && !row.catalogModel)
        .map((row) => ({ id: row.modelId, label: row.label })),
    ];
    const seen = new Set<string>();
    return entries
      .filter((entry) => {
        const key = entry.id.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return key.includes(query) || entry.label.toLowerCase().includes(query);
      })
      .slice(0, 6);
  });

  $effect(() => {
    if (open && !wasOpen) resetForOpen();
    wasOpen = open;
  });

  $effect(() => {
    if (routingTouched) return;
    if (!trimmedModelId) {
      selectedKeyIds = [];
      return;
    }
    selectedKeyIds = unboundSpecificKeys.length > 0 ? [unboundSpecificKeys[0].id] : [];
  });

  function resetForOpen(): void {
    const requested =
      initialProvider && providers.some((option) => option.value === initialProvider)
        ? initialProvider
        : null;
    providerValue =
      requested ??
      (providers.some((option) => option.value === providerValue)
        ? providerValue
        : (providers[0]?.value ?? ''));
    clearModelState();
    submitting = false;
    error = null;
  }

  function clearModelState(): void {
    modelId = '';
    prefilledModelId = '';
    upstreamModelId = '';
    inputPrice = '';
    outputPrice = '';
    cacheReadPrice = '';
    cacheWritePrice = '';
    reasoningPrice = '';
    selectedKeyIds = [];
    routingTouched = false;
    suggestionsDismissed = false;
  }

  function keyBindsModel(key: GatewayProviderKeyManagementRecord, model: string): boolean {
    if (!model) return false;
    const target = modelBindingKey(providerValue, model);
    return key.modelBindings.some(
      (binding) => binding.enabled && modelBindingKey(providerValue, binding.gatewayModelId) === target,
    );
  }

  function handleProviderChange(value: string): void {
    providerValue = value;
    clearModelState();
    error = null;
  }

  function handleModelInput(value: string): void {
    modelId = value;
    routingTouched = false;
    suggestionsDismissed = false;
    if (value.trim().toLowerCase() !== prefilledModelId) {
      prefilledModelId = '';
      inputPrice = '';
      outputPrice = '';
      cacheReadPrice = '';
      cacheWritePrice = '';
      reasoningPrice = '';
    }
  }

  function pickModel(id: string): void {
    modelId = id;
    prefilledModelId = id.trim().toLowerCase();
    suggestionsDismissed = true;
    inputPrice = '';
    outputPrice = '';
    cacheReadPrice = '';
    cacheWritePrice = '';
    reasoningPrice = '';
    upstreamModelId = '';
    routingTouched = false;
    selectedKeyIds = [];
  }

  function toggleKey(keyId: string, checked: boolean): void {
    routingTouched = true;
    selectedKeyIds = checked
      ? [...new Set([...selectedKeyIds, keyId])]
      : selectedKeyIds.filter((id) => id !== keyId);
  }

  function parsedPrices(): Record<string, number> {
    const inputs = [
      ['input', inputPrice],
      ['output', outputPrice],
      ['cache_read_input', cacheReadPrice],
      ['cache_creation_input', cacheWritePrice],
      ['output_reasoning', reasoningPrice],
    ] as const;
    const prices: Record<string, number> = {};
    for (const [key, value] of inputs) {
      const text = value.trim();
      if (!text) continue;
      const parsed = Number(text);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error('Prices must be non-negative numbers');
      }
      prices[key] = parsed / 1_000_000;
    }
    if (Object.keys(prices).length === 0) {
      throw new Error('Enter at least one price');
    }
    return prices;
  }

  async function handleSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!provider || !trimmedModelId || submitting) return;
    error = null;
    submitting = true;
    try {
      const client = apiClient.withProject(projectId);
      if (canCreatePrice) {
        const basePrice =
          existingRow?.priceModel?.source === 'default'
            ? existingRow.priceModel
            : catalogDefaultPrice;
        const providerId = basePrice
          ? (basePrice.providerId ?? null)
          : (existingRow?.priceProviderId ?? provider.value);
        await createModelPrice(client, {
          providerId,
          modelId: trimmedModelId,
          ...(basePrice ? { baseModelPriceId: basePrice.id } : {}),
          pricingTiers: [
            {
              id: 'default',
              name: 'Standard',
              isDefault: true,
              priority: 0,
              conditions: [],
              prices: parsedPrices(),
            },
          ],
        });
      }
      if (routingWillApply) {
        const targetKeys = unboundSpecificKeys.filter((key) => selectedKeyIds.includes(key.id));
        for (const key of targetKeys) {
          await upsertGatewayProviderKeyModelBinding(client, key.id, {
            gatewayModelId: trimmedModelId,
            upstreamModelId: upstreamModelId.trim() || undefined,
            enabled: true,
          });
        }
      }
      await invalidateAll();
      toast.success('Model added');
      onSaved();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not add model';
    } finally {
      submitting = false;
    }
  }
</script>

<Sheet.Root {open} onOpenChange={(next) => { if (!next) onClose(); }}>
  <Sheet.Content side="right" class="flex w-full flex-col gap-0 p-0 sm:max-w-[460px]">
    <Sheet.Header class="px-5 pb-2 pt-5">
      <Sheet.Title class="text-title-lg font-medium">Add model</Sheet.Title>
      <p class="mt-1 text-label text-muted-foreground">
        Price or route a model this project can use.
      </p>
    </Sheet.Header>

    <form onsubmit={handleSubmit} class="flex min-h-0 flex-1 flex-col">
      <div class="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
        <div class="space-y-1.5">
          <label class="text-label font-medium" for="add-model-provider">Provider</label>
          {#if lockProvider && provider}
            <div class="flex h-8 items-center gap-2 rounded-md border bg-muted/40 px-2.5 text-label">
              <img src={provider.iconHref} alt="" aria-hidden="true" class="size-4 object-contain" />
              {provider.label}
            </div>
          {:else}
            <Select.Root type="single" value={providerValue} onValueChange={handleProviderChange}>
              <Select.Trigger id="add-model-provider" class="!h-8 w-full justify-between text-label shadow-none">
                {provider?.label ?? 'Select a provider'}
              </Select.Trigger>
              <Select.Content class="max-h-64">
                {#each providers as option (option.value)}
                  <Select.Item value={option.value}>
                    <span class="flex min-w-0 items-center gap-2">
                      <img src={option.iconHref} alt="" aria-hidden="true" class="size-4 shrink-0 object-contain" />
                      <span class="truncate">{option.label}</span>
                    </span>
                  </Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          {/if}
        </div>

        <div class="space-y-1.5">
          <label class="text-label font-medium" for="add-model-id">Model ID</label>
          <Input
            id="add-model-id"
            value={modelId}
            class="h-8 font-mono text-label"
            placeholder={provider?.exampleModel || 'model-id'}
            autocomplete="off"
            oninput={(event) => handleModelInput(event.currentTarget.value)}
          />
          {#if trimmedModelId}
            {#if existingCustomized}
              <p class="text-caption text-warning-muted-foreground">
                This model already has a project price. Edit it on the Models page.
              </p>
            {:else if catalogEntry}
              <p class="text-caption text-muted-foreground">
                Catalog model{#if catalogDefaultPrice}
                  · default
                  {formatPrice(getPriceValue(catalogDefaultPrice, 'input'))} /
                  {formatPrice(getPriceValue(catalogDefaultPrice, 'output'))}
                {/if}
              </p>
            {:else}
              <p class="text-caption text-muted-foreground">
                Custom model id. It will be routed through this provider's keys.
              </p>
            {/if}
          {:else}
            <p class="text-caption text-muted-foreground">
              Use a catalog id or any id your endpoint accepts.
            </p>
          {/if}
          {#if !suggestionsDismissed && suggestions.length > 0}
            <div class="divide-y overflow-hidden rounded-xl border border-border/60 bg-card">
              {#each suggestions as suggestion (suggestion.id)}
                <button
                  type="button"
                  class="flex w-full min-w-0 items-center gap-3 px-2.5 py-2 text-left transition-colors hover:bg-muted/50"
                  onclick={() => pickModel(suggestion.id)}
                >
                  <span class="min-w-0 flex-1 truncate font-mono text-label">{suggestion.id}</span>
                  <span class="shrink-0 truncate text-caption text-muted-foreground">{suggestion.label}</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>

        <section class="space-y-2">
          <div>
            <p class="text-subhead font-medium">Price</p>
            <p class="text-caption text-muted-foreground">USD per 1M tokens. Optional.</p>
          </div>
          <div class="grid gap-2 sm:grid-cols-2">
            {#each editablePriceKeys.filter(([key]) => key === 'input' || key === 'output') as [key, label] (key)}
              <div class="space-y-1.5">
                <label class="text-label font-medium" for="add-model-price-{key}">{label}</label>
                <Input
                  id="add-model-price-{key}"
                  name="price_{key}"
                  type="number"
                  min="0"
                  step="0.000001"
                  value={key === 'input' ? inputPrice : outputPrice}
                  disabled={existingCustomized}
                  class="h-8 rounded-md text-label shadow-none"
                  placeholder="$ / 1M"
                  oninput={(event) => {
                    if (key === 'input') inputPrice = event.currentTarget.value;
                    else outputPrice = event.currentTarget.value;
                  }}
                />
              </div>
            {/each}
          </div>
          <details class="group/prices">
            <summary class="flex w-max cursor-pointer list-none items-center gap-1 text-label font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
              Cache and reasoning prices
            </summary>
            <div class="mt-2 grid gap-2 sm:grid-cols-3">
              {#each editablePriceKeys.filter(([key]) => !['input', 'output'].includes(key)) as [key, label] (key)}
                <div class="space-y-1.5">
                  <label class="text-label font-medium" for="add-model-price-{key}">{label}</label>
                  <Input
                    id="add-model-price-{key}"
                    name="price_{key}"
                    type="number"
                    min="0"
                    step="0.000001"
                    value={key === 'cache_read_input'
                      ? cacheReadPrice
                      : key === 'cache_creation_input'
                        ? cacheWritePrice
                        : reasoningPrice}
                    disabled={existingCustomized}
                    class="h-8 rounded-md text-label shadow-none"
                    placeholder="$ / 1M"
                    oninput={(event) => {
                      if (key === 'cache_read_input') cacheReadPrice = event.currentTarget.value;
                      else if (key === 'cache_creation_input') cacheWritePrice = event.currentTarget.value;
                      else reasoningPrice = event.currentTarget.value;
                    }}
                  />
                </div>
              {/each}
            </div>
          </details>
        </section>

        <section class="space-y-2">
          <p class="text-subhead font-medium">Routing</p>
          {#if routingMode === 'managed'}
            <p class="text-caption text-muted-foreground">
              Managed by the platform. No key configuration is required.
            </p>
          {:else if routingMode === 'needs-key'}
            <p class="text-caption text-muted-foreground">
              No ready key yet. The model will show as Needs key until
              <a class="underline underline-offset-4 hover:text-foreground" href="{workspaceProjectRoutes.providerDetail(projectSlug, providerValue)}#keys">a key is connected</a>.
            </p>
          {:else if routingMode === 'automatic'}
            <p class="text-caption text-muted-foreground">
              Routed automatically by {allModeKeys.map((key) => key.displayName).join(', ')}.
            </p>
          {:else}
            <p class="text-caption text-muted-foreground">
              These keys only route explicit mappings. Select the keys that should route this model.
            </p>
            <div class="divide-y overflow-hidden rounded-xl border border-border/60 bg-card">
              {#each unboundSpecificKeys as key (key.id)}
                <label class="flex cursor-pointer items-center gap-2.5 px-2.5 py-2 text-label">
                  <Checkbox
                    checked={selectedKeyIds.includes(key.id)}
                    onCheckedChange={(checked) => toggleKey(key.id, Boolean(checked))}
                  />
                  <span class="min-w-0 flex-1 truncate">{key.displayName}</span>
                </label>
              {/each}
              {#if unboundSpecificKeys.length === 0}
                <p class="px-2.5 py-2 text-caption text-muted-foreground">
                  Every ready key already maps this model.
                </p>
              {/if}
            </div>
            {#if selectedKeyIds.length > 0}
              <div class="space-y-1.5">
                <label class="text-label font-medium" for="add-model-upstream">
                  Upstream model id <span class="font-normal text-muted-foreground">· optional</span>
                </label>
                <Input
                  id="add-model-upstream"
                  bind:value={upstreamModelId}
                  class="h-8 font-mono text-label"
                  placeholder={trimmedModelId || 'Same as gateway id'}
                />
              </div>
            {/if}
          {/if}
        </section>

        {#if error}
          <p class="rounded-md border border-destructive/20 bg-destructive/10 px-2.5 py-2 text-caption text-destructive" role="status">
            {error}
          </p>
        {/if}
      </div>

      <div class="flex items-center justify-between gap-3 border-t border-border/40 px-5 py-3">
        <p class="min-w-0 text-caption text-muted-foreground">
          {#if !trimmedModelId}
            Enter a model id.
          {:else if existingCustomized && !routingWillApply}
            Already priced. Edit it on the Models page.
          {:else if !canCreatePrice && !routingWillApply}
            {routingMode === 'explicit'
              ? 'Enter a price or select a key.'
              : 'Enter a price to add this model.'}
          {/if}
        </p>
        <div class="flex shrink-0 items-center gap-2">
          <Button type="button" variant="outline" class="h-8 rounded-full text-label font-medium shadow-none" onclick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!canSubmit}
            aria-busy={submitting}
            class="h-8 px-4 text-label font-medium"
          >
            Add model
          </Button>
        </div>
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>
