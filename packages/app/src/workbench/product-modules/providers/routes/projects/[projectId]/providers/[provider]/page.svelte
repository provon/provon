<script lang="ts">
  import { page } from '$app/state';
  import { onDestroy } from 'svelte';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import type { GatewayProviderCatalog, GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import ProviderKeysPanel from '../ProviderKeysPanel.svelte';
  import ProviderSummaryCard from '../ProviderSummaryCard.svelte';
  import ProviderModelsCoverage from '../../../../../components/ProviderModelsCoverage.svelte';
  import DecisionModelsPanel from '../../../../../components/DecisionModelsPanel.svelte';
  import { buildModelInventory } from '../../../../../components/models-inventory-view';
  import { buildDecisionModelRows } from '../../../../../components/decision-models-view';
  import { providerIsDecisionOnly } from '../../../../../provider-family';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { GatewaySettingsRecord } from '@provon/gateway/settings/schema';

  let { data } = $props<{
    data: {
      project: { id: string; name: string; role: string };
      projectSlug: string;
      gatewaySettings: GatewaySettingsRecord | null;
      providerKeys: { keys: GatewayProviderKeyManagementRecord[] };
      gatewayBaseUrl: string;
      providerCatalog: GatewayProviderCatalog;
      providerOption: GatewayProviderOption;
      models: ModelPrice[];
    };
  }>();

  const provider = $derived(data.providerOption);
  const decisionProvider = $derived(providerIsDecisionOnly(provider));
  const providersHref = $derived(
    decisionProvider
      ? workspaceProjectRoutes.providerDecisions(data.projectSlug)
      : workspaceProjectRoutes.providers(data.projectSlug),
  );
  const modelsHref = $derived(
    decisionProvider
      ? `${page.url.pathname}#models`
      : workspaceProjectRoutes.models(data.projectSlug, {
          search: new URLSearchParams({ provider: provider.value }),
        }),
  );
  const modelsPlaygroundHref = $derived(
    decisionProvider ? workspaceProjectRoutes.playgroundDecisions(data.projectSlug) : undefined,
  );
  const managed = $derived(provider.managed === true);
  const gatewayEnabled = $derived(data.gatewaySettings?.enabled ?? true);
  const keyCount = $derived(data.providerKeys.keys.length);
  const readyKeyCount = $derived(
    data.providerKeys.keys.filter((key: GatewayProviderKeyManagementRecord) => {
      if (!key.enabled) return false;
      return (
        key.authType !== 'byok' ||
        key.credentials.some((credential) => credential.enabled && credential.hasSecret)
      );
    }).length,
  );
  const inventoryRows = $derived(
    buildModelInventory({
      providers: [provider],
      models: data.models,
      providerKeys: data.providerKeys.keys,
    }),
  );
  const decisionModelRows = $derived(
    decisionProvider
      ? buildDecisionModelRows({
          provider,
          keys: data.providerKeys.keys,
        })
      : [],
  );
  const routableModelCount = $derived(
    inventoryRows.filter((row) => row.status === 'ready').length,
  );
  const modelCount = $derived(decisionProvider ? decisionModelRows.length : routableModelCount);
  const modelsLabel = $derived(
    decisionProvider
      ? `${decisionModelRows.length} ${decisionModelRows.length === 1 ? 'model' : 'models'}`
      : `${routableModelCount} ${routableModelCount === 1 ? 'routable model' : 'routable models'}`,
  );

  $effect(() => {
    setPageBreadcrumb({
      label: data.providerOption.label,
      pathname: page.url.pathname,
    });
  });

  onDestroy(() => {
    setPageBreadcrumb(null);
  });

</script>

<svelte:head>
  <title>{data.providerOption.label} · {decisionProvider ? 'Decision models' : 'Providers'} · Provon</title>
</svelte:head>

<ProviderSummaryCard
    {provider}
    {providersHref}
    {gatewayEnabled}
    {keyCount}
    {readyKeyCount}
    {modelCount}
    modelsLabel={modelsLabel}
    {managed}
    {decisionProvider}
    {modelsHref}
    playgroundHref={modelsPlaygroundHref}
    backLabel={decisionProvider ? 'Back to decision models' : 'Back to providers'}
  />
  {#if !managed}
    <ProviderKeysPanel
      keys={data.providerKeys.keys}
      providerOption={data.providerOption}
      projectId={data.project.id}
      {readyKeyCount}
      capabilityScope={decisionProvider ? 'decision' : 'chat'}
    />
  {/if}
  {#if decisionProvider}
    <DecisionModelsPanel rows={decisionModelRows} />
  {:else}
    <ProviderModelsCoverage
      {provider}
      rows={inventoryRows}
      keys={data.providerKeys.keys}
      models={data.models}
      providers={data.providerCatalog.providers}
      projectId={data.project.id}
      projectSlug={data.projectSlug}
      {readyKeyCount}
      {managed}
    />
  {/if}
