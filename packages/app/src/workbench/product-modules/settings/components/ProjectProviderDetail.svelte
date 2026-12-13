<script lang="ts">
  import ProviderSummaryCard from '../../providers/routes/projects/[projectId]/providers/ProviderSummaryCard.svelte';
  import ProviderKeysPanel from '../../providers/routes/projects/[projectId]/providers/ProviderKeysPanel.svelte';
  import ProviderModelsCoverage from '../../providers/components/ProviderModelsCoverage.svelte';
  import DecisionModelsPanel from '../../providers/components/DecisionModelsPanel.svelte';
  import { buildModelInventory } from '../../providers/components/models-inventory-view';
  import { buildDecisionModelRows } from '../../providers/components/decision-models-view';
  import { providerIsDecisionOnly } from '../../providers/provider-family';
  import { targetBelongsToProviderGroup } from '$lib/gateway/provider-target-grouping';
  import { filterGatewayModelPricesForProvider } from '@provon/gateway/models/filters';
  import type { GatewayModelOption, GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import { apiClient } from '$lib/api/browser-client';
  import { listModelPrices } from '../../providers/client/model-pricing';
  import type { ProvidersInventoryData } from '../../providers/inventory-data';

  let {
    project,
    provider,
    inventory,
    modelOptions = [],
    onBack,
    onOpenPlayground,
    onOpenModel,
    onChanged,
  }: {
    project: { id: string; slug: string };
    provider: GatewayProviderOption;
    inventory: ProvidersInventoryData;
    modelOptions?: readonly GatewayModelOption[];
    onBack: () => void;
    onOpenPlayground?: () => void;
    /** Open a chat model in the Playground drill inside the Settings overlay. */
    onOpenModel?: (model: GatewayModelOption) => void;
    onChanged: () => Promise<void>;
  } = $props();

  const decisionProvider = $derived(providerIsDecisionOnly(provider));
  const managed = $derived(provider.managed === true);

  const providerKeys = $derived(
    inventory.providerKeys.keys.filter((key) =>
      targetBelongsToProviderGroup(provider.value, key),
    ),
  );

  const readyKeyCount = $derived(
    providerKeys.filter((key: GatewayProviderKeyManagementRecord) => {
      if (!key.enabled) return false;
      return (
        key.authType !== 'byok' ||
        key.credentials.some((credential) => credential.enabled && credential.hasSecret)
      );
    }).length,
  );

  let modelPrices = $state<ModelPrice[]>([]);
  let pricesLoadedFor = $state<string | null>(null);

  async function loadPrices(): Promise<void> {
    const client = apiClient.withProject(project.id);
    const result = await listModelPrices(client).catch(() => ({ models: [] }));
    modelPrices = filterGatewayModelPricesForProvider(provider.value, result.models);
    pricesLoadedFor = provider.value;
  }

  $effect(() => {
    if (pricesLoadedFor !== provider.value) void loadPrices();
  });

  const inventoryRows = $derived(
    buildModelInventory({
      providers: [provider],
      models: modelPrices,
      providerKeys,
    }),
  );
  const decisionModelRows = $derived(
    decisionProvider ? buildDecisionModelRows({ provider, keys: providerKeys }) : [],
  );
  const routableModelCount = $derived(inventoryRows.filter((row) => row.status === 'ready').length);
  const modelCount = $derived(decisionProvider ? decisionModelRows.length : routableModelCount);
  const modelsLabel = $derived(
    decisionProvider
      ? `${decisionModelRows.length} ${decisionModelRows.length === 1 ? 'model' : 'models'}`
      : `${routableModelCount} ${routableModelCount === 1 ? 'routable model' : 'routable models'}`,
  );

  async function handleKeysChanged(): Promise<void> {
    await onChanged();
    // Key/binding changes can alter readiness; refresh prices too (cheap).
    await loadPrices();
  }
</script>

<div class="space-y-6">
  <ProviderSummaryCard
    {provider}
    providersHref={`/settings/projects/${project.slug}/models`}
    gatewayEnabled={inventory.gatewaySettings?.enabled ?? true}
    keyCount={providerKeys.length}
    {readyKeyCount}
    {modelCount}
    {modelsLabel}
    {managed}
    {decisionProvider}
    backLabel="Back to models"
    onBack={onBack}
    onOpenPlayground={decisionProvider ? onOpenPlayground : undefined}
  />

  {#if !managed}
    <ProviderKeysPanel
      keys={providerKeys}
      providerOption={provider}
      projectId={project.id}
      {readyKeyCount}
      capabilityScope={decisionProvider ? 'decision' : 'chat'}
      onChanged={handleKeysChanged}
    />
  {/if}

  {#if decisionProvider}
    <DecisionModelsPanel rows={decisionModelRows} />
  {:else}
    <ProviderModelsCoverage
      {provider}
      rows={inventoryRows}
      keys={providerKeys}
      models={modelPrices}
      providers={inventory.providerCatalog.providers}
      projectId={project.id}
      projectSlug={project.slug}
      {readyKeyCount}
      {managed}
      {modelOptions}
      {onOpenModel}
      onModelsChanged={handleKeysChanged}
    />
  {/if}
</div>
