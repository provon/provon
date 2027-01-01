<script lang="ts">
  import { onMount } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import { toast } from 'svelte-sonner';
  import { apiClient } from '$lib/api/browser-client';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import * as Select from '$lib/components/ui/select';
  import type { GatewayProviderOption, GatewayModelOption } from '$lib/gateway/provider-catalog';
  import {
    filterGatewayModelPricesForProvider,
  } from '@provon/gateway/models/filters';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import { workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import {
    deleteGatewayProviderKeyModelBinding,
    upsertGatewayProviderKeyModelBinding,
  } from '$lib/api/gateway';
  import { createModelPrice, updateModelPrice } from '../client/model-pricing';
  import {
    catalogModelFor,
    modelBindingKey,
    type ModelInventoryRow,
  } from './models-inventory-view';
  import {
    formatPrice,
    getPriceValue,
    modelPriceId,
  } from './provider-models-view';
  import type { ModelBindingTarget } from './model-row-bindings';
  import type { GatewayProviderFamily } from '../provider-family';
  import ModelPriceFields from './ModelPriceFields.svelte';
  import ModelRoutingKeys from './ModelRoutingKeys.svelte';
  import {
    buildCreateKeyDrafts,
    buildEditKeyDrafts,
    EMPTY_PRICE_DRAFT,
    findInventoryRowForModel,
    parseModelPriceDraft,
    priceDraftFromModel,
    priceDraftHasValue,
    resolveBindingWrites,
    resolveModelRoutingMode,
    routingKeyGroups,
    type ModelKeyDraft,
    type ModelPriceDraft,
  } from './model-dialog-view';

  let {
    organizationId,
    organizationSlug,
    providers,
    models = [],
    keys,
    rows,
    family = 'chat',
    mode = 'create',
    initialProvider = null,
    lockProvider = false,
    option = null,
    targets = [],
    onClose,
    onSaved,
  }: {
    organizationId: string;
    organizationSlug: string;
    providers: readonly GatewayProviderOption[];
    models?: readonly ModelPrice[];
    keys: readonly GatewayProviderKeyManagementRecord[];
    rows: readonly ModelInventoryRow[];
    family?: GatewayProviderFamily;
    mode?: 'create' | 'edit';
    initialProvider?: string | null;
    lockProvider?: boolean;
    option?: GatewayModelOption | null;
    targets?: readonly ModelBindingTarget[];
    onClose: () => void;
    onSaved?: () => void | Promise<void>;
  } = $props();

  const editGatewayModelId = $derived(
    mode === 'edit' ? (targets[0]?.gatewayModelId ?? option?.model ?? '') : '',
  );

  let providerValue = $state('');
  let modelId = $state('');
  let priceDraft = $state<ModelPriceDraft>({ ...EMPTY_PRICE_DRAFT });
  let priceInitialSignature = $state('');
  let keyDrafts = $state<ModelKeyDraft[]>([]);
  let suggestionsDismissed = $state(false);
  let submitting = $state(false);
  let error = $state<string | null>(null);
  /**
   * Price already committed during this dialog session. A failed later binding
   * write leaves the dialog open, so a retry must update this price instead of
   * POSTing a second definition that the (organization, provider, model) unique
   * index rejects.
   */
  let savedPrice = $state<{
    id: string;
    modelId: string;
    providerId: string | null;
  } | null>(null);
  let hydrated = false;

  const provider = $derived(providers.find((optionItem) => optionItem.value === providerValue) ?? null);
  const trimmedModelId = $derived(modelId.trim());
  const groups = $derived(routingKeyGroups(providerValue, keys));
  const routingMode = $derived(resolveModelRoutingMode(provider, groups));

  const inventoryRow = $derived(
    mode === 'edit' && option && providerValue
      ? findInventoryRowForModel(rows, providerValue, option.model)
      : null,
  );

  const catalogEntry = $derived(
    mode === 'create' && trimmedModelId
      ? catalogModelFor(provider ?? undefined, trimmedModelId)
      : null,
  );
  const existingRow = $derived(
    mode === 'create' && providerValue && trimmedModelId
      ? rows.find((row) => {
          const target = modelBindingKey(providerValue, trimmedModelId);
          return modelBindingKey(row.provider, row.modelId) === target;
        }) ?? null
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
  const effectivePrice = $derived(
    inventoryRow?.priceModel ?? existingRow?.priceModel ?? catalogDefaultPrice,
  );
  const existingCustomized = $derived(
    Boolean(existingRow?.priceModel && existingRow.priceModel.source !== 'default'),
  );
  const pricesProvided = $derived(priceDraftHasValue(priceDraft));
  const priceDirty = $derived(
    mode === 'create'
      ? pricesProvided && !existingCustomized
      : JSON.stringify(priceDraft) !== priceInitialSignature,
  );

  const routingWillApply = $derived(
    mode === 'create' &&
      routingMode === 'explicit' &&
      keyDrafts.some((draft) => draft.selected),
  );
  const selectedKeyCount = $derived(keyDrafts.filter((draft) => draft.selected).length);
  const canCreatePrice = $derived(pricesProvided && !existingCustomized);
  const canSubmit = $derived(
    Boolean(trimmedModelId) &&
      !submitting &&
      (mode === 'edit' || (Boolean(provider) && (canCreatePrice || routingWillApply))),
  );

  const suggestions = $derived.by(() => {
    if (mode !== 'create' || !provider || !trimmedModelId) return [];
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

  onMount(() => {
    if (mode === 'edit') {
      hydrateEdit();
      return;
    }
    resetForOpen();
  });

  // Create mode: derive the selectable key rows from identity. Toggling a row
  // mutates the drafts without changing these dependencies, so manual picks
  // survive until the provider/model identity changes.
  $effect(() => {
    if (mode !== 'create') return;
    void providerValue;
    void trimmedModelId;
    keyDrafts = buildCreateKeyDrafts(
      providerValue,
      trimmedModelId,
      keys,
      trimmedModelId.length > 0,
    );
  });

  function hydrateEdit(): void {
    if (hydrated) return;
    hydrated = true;
    providerValue = option?.provider ?? '';
    modelId = editGatewayModelId;
    keyDrafts = buildEditKeyDrafts(providerValue, keys, targets);
    const draft = priceDraftFromModel(effectivePrice);
    priceDraft = draft;
    priceInitialSignature = JSON.stringify(draft);
  }

  function resetForOpen(): void {
    const requested =
      initialProvider && providers.some((optionItem) => optionItem.value === initialProvider)
        ? initialProvider
        : null;
    providerValue =
      requested ??
      (providers.some((optionItem) => optionItem.value === providerValue)
        ? providerValue
        : (providers[0]?.value ?? ''));
    clearModelState();
    submitting = false;
    error = null;
  }

  function clearModelState(): void {
    modelId = '';
    priceDraft = { ...EMPTY_PRICE_DRAFT };
    priceInitialSignature = '';
    keyDrafts = [];
    suggestionsDismissed = false;
    savedPrice = null;
  }

  function handleProviderChange(value: string): void {
    providerValue = value;
    clearModelState();
    error = null;
  }

  function handleModelInput(value: string): void {
    modelId = value;
    suggestionsDismissed = false;
  }

  function pickModel(id: string): void {
    modelId = id;
    suggestionsDismissed = true;
    priceDraft = { ...EMPTY_PRICE_DRAFT };
  }

  function priceTiers(prices: Record<string, number>) {
    return [
      {
        id: 'default',
        name: 'Standard',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices,
      },
    ];
  }

  async function persistPrice(
    client: ReturnType<typeof apiClient.withOrganization>,
    prices: Record<string, number>,
  ): Promise<{ id: string; providerId: string | null }> {
    const pricingTiers = priceTiers(prices);
    const priceModelId = mode === 'edit' ? (inventoryRow?.modelId ?? trimmedModelId) : trimmedModelId;
    const sessionPrice = savedPrice && savedPrice.modelId === priceModelId ? savedPrice : null;

    if (mode === 'edit') {
      const customPrice = effectivePrice && modelPriceId(effectivePrice) ? effectivePrice : null;
      const existingId = sessionPrice?.id ?? customPrice?.id ?? null;
      const providerId =
        sessionPrice?.providerId ??
        customPrice?.providerId ??
        inventoryRow?.priceProviderId ??
        provider?.value ??
        null;
      if (existingId) {
        const result = await updateModelPrice(client, existingId, {
          providerId,
          modelId: priceModelId,
          pricingTiers,
        });
        return { id: result.model.id, providerId };
      }
      const basePrice = effectivePrice && effectivePrice.source === 'default' ? effectivePrice : null;
      const createProviderId =
        basePrice?.providerId ?? inventoryRow?.priceProviderId ?? provider?.value ?? null;
      const result = await createModelPrice(client, {
        providerId: createProviderId,
        modelId: priceModelId,
        ...(basePrice ? { baseModelPriceId: basePrice.id } : {}),
        pricingTiers,
      });
      return { id: result.model.id, providerId: createProviderId };
    }

    if (sessionPrice) {
      const result = await updateModelPrice(client, sessionPrice.id, {
        providerId: sessionPrice.providerId,
        modelId: priceModelId,
        pricingTiers,
      });
      return { id: result.model.id, providerId: sessionPrice.providerId };
    }

    const basePrice =
      existingRow?.priceModel?.source === 'default'
        ? existingRow.priceModel
        : catalogDefaultPrice;
    const providerId = basePrice
      ? (basePrice.providerId ?? null)
      : (existingRow?.priceProviderId ?? provider?.value ?? null);
    const result = await createModelPrice(client, {
      providerId,
      modelId: priceModelId,
      ...(basePrice ? { baseModelPriceId: basePrice.id } : {}),
      pricingTiers,
    });
    return { id: result.model.id, providerId };
  }

  async function handleSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!trimmedModelId || submitting) return;
    if (mode === 'create' && !provider) return;
    error = null;
    submitting = true;
    try {
      const client = apiClient.withOrganization(organizationId);
      const prices = parseModelPriceDraft(priceDraft);
      if (Object.keys(prices).length > 0 && priceDirty) {
        const saved = await persistPrice(client, prices);
        const savedModelId =
          mode === 'edit' ? (inventoryRow?.modelId ?? trimmedModelId) : trimmedModelId;
        savedPrice = { ...saved, modelId: savedModelId };
      }

      const gatewayModelId = mode === 'edit' ? editGatewayModelId || trimmedModelId : trimmedModelId;
      const { writes, deletes } = resolveBindingWrites({
        drafts: keyDrafts,
        gatewayModelId,
        family,
        supportedEndpoints: provider?.endpoints,
      });

      if (mode === 'edit') {
        for (const deletion of deletes) {
          await deleteGatewayProviderKeyModelBinding(client, deletion.keyId, deletion.bindingId);
        }
      }

      for (const write of writes) {
        await upsertGatewayProviderKeyModelBinding(client, write.keyId, {
          bindingId: write.bindingId,
          gatewayModelId: write.gatewayModelId,
          upstreamModelId: write.upstreamModelId,
          endpointTypes: write.endpointTypes,
          features: write.features,
          contextWindow: write.contextWindow,
          maxOutputTokens: write.maxOutputTokens,
          enabled: write.enabled,
        });
      }

      toast.success(mode === 'edit' ? 'Model updated' : 'Model added');
      // All mutations are committed. Close immediately; refresh is best-effort
      // so a refresh failure can neither reopen the dialog nor make the user
      // re-run (and potentially duplicate) the write plan.
      submitting = false;
      onClose();
      void Promise.resolve()
        .then(() => invalidateAll().catch(() => undefined))
        .then(() => onSaved?.())
        .catch(() => {
          toast.warning('Saved, but the model list could not be refreshed.');
        });
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not save model';
      submitting = false;
    }
  }

  const footerHint = $derived.by(() => {
    if (mode === 'edit') {
      return selectedKeyCount > 0
        ? `${selectedKeyCount} key${selectedKeyCount === 1 ? '' : 's'} routing this model.`
        : 'Select at least one key to keep the model routed.';
    }
    if (!trimmedModelId) return 'Enter a model id.';
    if (existingCustomized && !routingWillApply) return 'Already priced. Edit it on the Models page.';
    if (!canCreatePrice && !routingWillApply) {
      return routingMode === 'explicit' ? 'Enter a price or select a key.' : 'Enter a price to add this model.';
    }
    return '';
  });
</script>

<form onsubmit={handleSubmit} class="flex min-h-0 flex-1 flex-col">
  <div class="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
    <div class="space-y-1.5">
      <label class="text-label font-medium" for="model-provider">Provider</label>
      {#if mode === 'edit' || (lockProvider && provider)}
        <div class="flex h-8 items-center gap-2 rounded-md border bg-muted/40 px-2.5 text-label">
          {#if provider?.iconHref}
            <img src={provider.iconHref} alt="" aria-hidden="true" class="size-4 object-contain" />
          {/if}
          {provider?.label ?? providerValue}
        </div>
      {:else}
        <Select.Root type="single" value={providerValue} onValueChange={handleProviderChange}>
          <Select.Trigger id="model-provider" class="!h-8 w-full justify-between text-label shadow-none">
            {provider?.label ?? 'Select a provider'}
          </Select.Trigger>
          <Select.Content class="max-h-64">
            {#each providers as optionItem (optionItem.value)}
              <Select.Item value={optionItem.value}>
                <span class="flex min-w-0 items-center gap-2">
                  <img src={optionItem.iconHref} alt="" aria-hidden="true" class="size-4 shrink-0 object-contain" />
                  <span class="truncate">{optionItem.label}</span>
                </span>
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      {/if}
    </div>

    <div class="space-y-1.5">
      <label class="text-label font-medium" for="model-id">Model ID</label>
      <Input
        id="model-id"
        value={modelId}
        disabled={mode === 'edit'}
        class="h-8 font-mono text-label disabled:opacity-70"
        placeholder={provider?.exampleModel || 'model-id'}
        autocomplete="off"
        oninput={(event) => handleModelInput(event.currentTarget.value)}
      />
      {#if mode === 'create' && trimmedModelId}
        {#if existingCustomized}
          <p class="text-caption text-warning-muted-foreground">
            This model already has an organization price. Edit it on the Models page.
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
      {:else if mode === 'create'}
        <p class="text-caption text-muted-foreground">
          Use a catalog id or any id your endpoint accepts.
        </p>
      {/if}
      {#if mode === 'create' && !suggestionsDismissed && suggestions.length > 0}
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

    <ModelPriceFields
      bind:inputPrice={priceDraft.input}
      bind:outputPrice={priceDraft.output}
      bind:cacheReadPrice={priceDraft.cacheRead}
      bind:cacheWritePrice={priceDraft.cacheWrite}
      bind:reasoningPrice={priceDraft.reasoning}
      disabled={mode === 'create' && existingCustomized}
    />

    <section class="space-y-2">
      <p class="text-subhead font-medium">Routing</p>
      {#if mode === 'create'}
        {#if routingMode === 'managed'}
          <p class="text-caption text-muted-foreground">
            Managed by the platform. No key configuration is required.
          </p>
        {:else if routingMode === 'needs-key'}
          <p class="text-caption text-muted-foreground">
            No ready key yet. The model will show as Needs key until
            <a class="underline underline-offset-4 hover:text-foreground" href={workspaceOrganizationRoutes.models(organizationSlug)}>a key is connected</a>.
          </p>
        {:else if routingMode === 'automatic'}
          <p class="text-caption text-muted-foreground">
            Routed automatically by {groups.automaticKeys.map((key) => key.displayName).join(', ')}.
          </p>
        {:else}
          <p class="text-caption text-muted-foreground">
            These keys only route explicit mappings. Select the keys that should route this model.
          </p>
          <ModelRoutingKeys
            drafts={keyDrafts}
            disabled={submitting}
            upstreamPlaceholder={trimmedModelId || 'Same as gateway id'}
          />
        {/if}
      {:else}
        <p class="text-caption text-muted-foreground">
          Choose the keys that route this model. Each key can map a different upstream model id.
        </p>
        <ModelRoutingKeys
          drafts={keyDrafts}
          disabled={submitting}
          upstreamPlaceholder={trimmedModelId || 'Same as gateway id'}
        />
      {/if}
    </section>

    {#if error}
      <p class="rounded-md border border-destructive/20 bg-destructive/10 px-2.5 py-2 text-caption text-destructive [overflow-wrap:anywhere]" role="status">
        {error}
      </p>
    {/if}
  </div>

  <div class="flex shrink-0 items-center justify-between gap-3 border-t border-border/40 px-6 py-4">
    <p class="min-w-0 text-caption text-muted-foreground">
      {footerHint}
    </p>
    <div class="flex shrink-0 items-center gap-2">
      <Button type="button" variant="outline" class="h-8 rounded-full text-label font-medium shadow-none" onclick={onClose} disabled={submitting}>
        Cancel
      </Button>
      <Button
        type="submit"
        disabled={!canSubmit}
        aria-busy={submitting}
        class="h-8 px-4 text-label font-medium"
      >
        {submitting ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Add model'}
      </Button>
    </div>
  </div>
</form>
