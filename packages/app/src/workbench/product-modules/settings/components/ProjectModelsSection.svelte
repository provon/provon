<script lang="ts">
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import { Button } from '$lib/components/ui/button';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import { apiClient } from '$lib/api/browser-client';
  import { getGatewayModelSelectionManifest } from '$lib/api/gateway';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import ConfiguredModelsTable from '../../providers/components/ConfiguredModelsTable.svelte';
  import ProvidersInventoryPage from '../../providers/components/ProvidersInventoryPage.svelte';
  import {
    loadProvidersInventoryData,
    type ProvidersInventoryData,
  } from '../../providers/inventory-data';
  import type { GatewayProviderFamily } from '../../providers/provider-family';
  import {
    currentSettingsHref,
    navigateSettings,
    settingsHistoryHref,
  } from '../settings-url';
  import ProjectProviderDetail from './ProjectProviderDetail.svelte';
  import ProjectPlaygroundDrill from './ProjectPlaygroundDrill.svelte';
  import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import { listModelPrices } from '../../providers/client/model-pricing';
  import { buildModelInventory } from '../../providers/components/models-inventory-view';

  type Drill =
    | { kind: 'list' }
    | { kind: 'provider'; provider: GatewayProviderOption }
    | { kind: 'playground'; family: 'chat' | 'decision'; model: GatewayModelOption | null };

  let {
    project,
    onPlaygroundChange,
  }: {
    project: { id: string; slug: string; name: string; role: string };
    /** The overlay content pane switches to a fixed-height console layout while Playground is open. */
    onPlaygroundChange?: (active: boolean) => void;
  } = $props();

  let inventory = $state<ProvidersInventoryData | null>(null);
  let chatOptions = $state<GatewayModelOption[]>([]);
  let decisionOptions = $state<GatewayModelOption[]>([]);
  let modelPrices = $state<ModelPrice[]>([]);
  let connectedProviderCount = $state(0);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let requestToken = 0;
  let drill = $state<Drill>({ kind: 'list' });

  // Shallow settings routing uses pushState/replaceState, which update page.state but not
  // SvelteKit's page.url. The canonical href (including ?family) therefore lives in state;
  // direct loads fall back to the live location.
  const settingsHref = $derived(settingsHistoryHref() ?? currentSettingsHref());
  const family = $derived<GatewayProviderFamily>(
    settingsHref &&
      new URL(settingsHref, 'http://settings.local').searchParams.get('family') === 'decision'
      ? 'decision'
      : 'chat',
  );
  const familyOptions = $derived(family === 'decision' ? decisionOptions : chatOptions);

  // Single price resolution shared by the ready-model table and provider detail,
  // so the auxiliary catalog price stays consistent across surfaces.
  const inventoryRows = $derived(
    inventory
      ? buildModelInventory({
          providers: inventory.providerCatalog.providers,
          models: modelPrices,
          providerKeys: inventory.providerKeys.keys,
        })
      : [],
  );

  async function load(): Promise<void> {
    const token = ++requestToken;
    loading = true;
    error = null;
    try {
      const client = apiClient.withProject(project.id);
      const [inventoryResult, chatManifest, decisionManifest, priceResult] = await Promise.all([
        loadProvidersInventoryData(client, project, project.slug),
        getGatewayModelSelectionManifest(client, {
          endpoint: 'chat-completions',
          features: ['streaming'],
        }).catch(() => null),
        getGatewayModelSelectionManifest(client, { endpoint: 'decisions' }).catch(() => null),
        listModelPrices(client).catch(() => ({ models: [] })),
      ]);
      if (token !== requestToken) return;
      inventory = inventoryResult;
      chatOptions = chatManifest?.options ?? [];
      decisionOptions = decisionManifest?.options ?? [];
      modelPrices = priceResult.models;
      connectedProviderCount =
        chatManifest?.providers.filter((provider) => provider.status === 'ready').length ?? 0;
    } catch (cause) {
      if (token !== requestToken) return;
      error = cause instanceof Error ? cause.message : 'Could not load model settings.';
    } finally {
      if (token === requestToken) loading = false;
    }
  }

  /** Silent refetch used after key/mapping mutations inside the provider drill. */
  async function reloadInventory(): Promise<void> {
    const client = apiClient.withProject(project.id);
    const [inventoryResult, priceResult] = await Promise.all([
      loadProvidersInventoryData(client, project, project.slug),
      listModelPrices(client).catch(() => ({ models: [] })),
    ]);
    inventory = inventoryResult;
    modelPrices = priceResult.models;
  }

  $effect(() => {
    // Re-load whenever the scoped project changes.
    void project.id;
    void load();
  });

  // The Playground is a dense console: let the hosting pane use the fixed-height flex chain.
  $effect(() => {
    const active = drill.kind === 'playground';
    onPlaygroundChange?.(active);
    return () => onPlaygroundChange?.(false);
  });

  function changeFamily(next: GatewayProviderFamily): void {
    if (next === family) return;
    navigateSettings(
      next === 'decision'
        ? workspaceProjectRoutes.modelsDecision(project.slug)
        : workspaceProjectRoutes.models(project.slug),
    );
  }

  function openProvider(provider: GatewayProviderOption): void {
    drill = { kind: 'provider', provider };
  }

  function openModel(model: GatewayModelOption): void {
    drill = { kind: 'playground', family, model };
  }

  function openDecisionPlayground(): void {
    drill = { kind: 'playground', family: 'decision', model: null };
  }

  function switchPlaygroundFamily(next: 'chat' | 'decision'): void {
    drill = { kind: 'playground', family: next, model: null };
  }

  function backToList(): void {
    drill = { kind: 'list' };
  }
</script>

<svelte:head>
  <title>Models · Settings · Provon</title>
</svelte:head>

{#if loading}
  <SettingsSection title="Models" description="Providers and models for Guardrails checks, Findings review, and Playground." class="max-w-none">
    <div class="space-y-4" aria-label="Loading models">
      <Skeleton class="h-6 w-48" />
      <Skeleton class="h-24 w-full rounded-2xl" />
      <Skeleton class="h-40 w-full rounded-2xl" />
    </div>
  </SettingsSection>
{:else if error || !inventory}
  <SettingsSection title="Models" description="Providers and models for Guardrails checks, Findings review, and Playground." class="max-w-none">
    <div class="flex flex-col items-start gap-3 rounded-2xl border border-border/60 p-6">
      <p class="text-body text-muted-foreground">
        {error ?? 'Could not load model settings.'}
      </p>
      <Button type="button" variant="outline" size="sm" onclick={() => void load()}>
        Try again
      </Button>
    </div>
  </SettingsSection>
{:else if drill.kind === 'provider'}
  <ProjectProviderDetail
    {project}
    provider={drill.provider}
    {inventory}
    modelOptions={chatOptions}
    onBack={backToList}
    onOpenPlayground={openDecisionPlayground}
    onOpenModel={openModel}
    onChanged={reloadInventory}
  />
{:else if drill.kind === 'playground'}
  <ProjectPlaygroundDrill
    {project}
    family={drill.family}
    modelOptions={drill.family === 'decision' ? decisionOptions : chatOptions}
    initialModel={drill.model?.value ?? null}
    {connectedProviderCount}
    gatewayEnabled={inventory.gatewaySettings?.enabled ?? true}
    onBack={backToList}
    onSwitchFamily={switchPlaygroundFamily}
  />
{:else}
  <SettingsSection
    title="Models"
    description="Providers and models for Guardrails checks, Findings review, and Playground."
    class="max-w-none"
  >
    <ProvidersInventoryPage
      data={inventory}
      {family}
      onFamilyChange={changeFamily}
      onOpenProvider={openProvider}
    >
      {#snippet topSnippet()}
        <ConfiguredModelsTable
          {family}
          projectSlug={project.slug}
          options={familyOptions}
          {inventoryRows}
          onOpenModel={openModel}
        />
      {/snippet}
    </ProvidersInventoryPage>
  </SettingsSection>
{/if}
