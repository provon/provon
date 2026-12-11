<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { GatewayProviderCatalog, GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
  import ToolbarScrollTrack from '$lib/components/shell/ToolbarScrollTrack.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { Segmented } from '$lib/components/ui/segmented';
  import { Switch } from '$lib/components/ui/switch';
  import TraceCaptureControl from './TraceCaptureControl.svelte';
  import RoutingControl from './RoutingControl.svelte';
  import ProvidersViewSwitch from './ProvidersViewSwitch.svelte';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import StatusCount from '$lib/components/shell/StatusCount.svelte';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import Server from '@lucide/svelte/icons/server';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import type { GatewayCapabilityMatrix, GatewayProviderKeyCapabilityMatrixEntry } from '@provon/gateway/providers/capabilities';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import { defaultGatewayTraceCaptureConfig } from '@provon/gateway/telemetry/trace-capture';
  import type { GatewayIntegrationConfig, GatewaySettingsRecord } from '@provon/gateway/settings/schema';
  import type { GatewayTraceCaptureConfig } from '@provon/gateway/telemetry/trace-capture';
  import { toast } from 'svelte-sonner';
  import { apiClient } from '$lib/api/browser-client';
  import { deleteGatewaySettings, pauseGateway, resumeGateway, updateGatewayObservability } from '$lib/api/gateway';
  import { goto, invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import {
    providerBelongsToFamily,
    providerKeyBelongsToFamily,
    type GatewayProviderFamily,
  } from '../provider-family';
  import { buildDecisionModelRows } from './decision-models-view';

  type ProvidersInventoryData = {
    project: { id: string; name: string; role: string };
    projectSlug: string;
    gatewaySettings: GatewaySettingsRecord | null;
    capabilityMatrix: GatewayCapabilityMatrix;
    providerCatalog: GatewayProviderCatalog;
    providerKeys: { keys: GatewayProviderKeyManagementRecord[]; error?: string };
  };

  let {
    data,
    family,
  }: {
    data: ProvidersInventoryData;
    family: GatewayProviderFamily;
  } = $props();

  type MatrixKey = GatewayProviderKeyCapabilityMatrixEntry;
  type ProviderRow = GatewayProviderOption;

  const providerOptions: GatewayProviderOption[] = $derived(data.providerCatalog.providers);
  const providerOptionsByValue = $derived(
    new Map(providerOptions.map((provider) => [provider.value, provider])),
  );
  const gatewayEnabled = $derived(data.gatewaySettings?.enabled ?? true);
  const gatewayPaused = $derived(!gatewayEnabled);
  // The overflow menu only holds "Remove all settings": the trigger stays in the
  // toolbar, but the item is inert until a stored record exists to remove.
  const canRemoveGatewaySettings = $derived(family === 'chat' && Boolean(data.gatewaySettings));

  // Chat and decision inventories share the provider object but not the
  // configuration surface, so each view only receives the providers whose
  // drivers can serve its endpoints.
  const providerRows = $derived(
    providerOptions.filter((provider) => providerBelongsToFamily(provider, family)),
  );

  const matrixKeys = $derived(data.capabilityMatrix.keys);
  const familyMatrixKeys = $derived(
    matrixKeys.filter((key) =>
      providerKeyBelongsToFamily(key, providerOptionsByValue.get(key.provider), family),
    ),
  );
  const familyManagedKeys = $derived(
    data.providerKeys.keys.filter((key) =>
      providerKeyBelongsToFamily(key, providerOptionsByValue.get(key.provider), family),
    ),
  );
  const managedKeyById = $derived(new Map(familyManagedKeys.map((key) => [key.id, key])));
  const orderedFamilyKeys = $derived.by(() => {
    const providerOrder = new Map(providerRows.map((provider, index) => [provider.value, index]));
    return [...familyMatrixKeys].sort((left, right) => {
      const leftIndex = providerOrder.get(left.provider) ?? Number.MAX_SAFE_INTEGER;
      const rightIndex = providerOrder.get(right.provider) ?? Number.MAX_SAFE_INTEGER;
      return leftIndex - rightIndex || left.priority - right.priority;
    });
  });

  let configuredView = $state<'providers' | 'keys'>('providers');
  let routingPopoverOpen = $state(false);
  $effect(() => {
    if (family === 'chat' && page.url.searchParams.get('panel') === 'routing') {
      routingPopoverOpen = true;
    }
  });
  let removeDialogOpen = $state(false);
  let removeSubmitting = $state(false);
  let observabilitySubmitting = $state(false);
  let gatewayStatusSubmitting = $state(false);
  // The switch reflects the click immediately; the loaded record re-syncs it.
  let gatewaySwitchChecked = $state(untrack(() => gatewayEnabled));
  $effect(() => {
    gatewaySwitchChecked = gatewayEnabled;
  });

  onMount(() => {
    if (family !== 'decision') return;
    setPageBreadcrumb({ label: 'Decision models', pathname: page.url.pathname });
    return () => setPageBreadcrumb(null);
  });

  const configuredProviderRows = $derived(providerRows.filter((provider) => providerHasConnection(provider)));

  const liveProviderRows = $derived(
    gatewayEnabled
      ? configuredProviderRows.filter(
          (provider) => provider.managed || matrixReadyKeyCount(provider.value) > 0,
        )
      : [],
  );
  const liveProviderCount = $derived(liveProviderRows.length);

  const configuredGroup = $derived(providerRows.filter((provider) => providerHasConnection(provider)));
  const unconfiguredGroup = $derived(
    providerRows.filter((provider) => !providerHasConnection(provider)),
  );
  const configuredViewOptions = $derived([
    { value: 'providers' as const, label: `Providers ${configuredGroup.length}` },
    { value: 'keys' as const, label: `Keys ${familyMatrixKeys.length}` },
  ]);

  function gatewayConfig(record: GatewaySettingsRecord | null): GatewayIntegrationConfig {
    return (record?.config as GatewayIntegrationConfig | undefined) ?? { providers: [] };
  }

  /**
   * The trace-capture config as the server last confirmed it.
   *
   * Seeded from the page load and then advanced by each successful write, using the record the POST
   * returns. That response is already the normalized, persisted state, so `invalidateAll()` would
   * only refetch what we are holding — at the cost of tearing down and rebuilding the whole page,
   * which is visible as a flash inside the open popover on every click.
   */
  let confirmedTraceCapture = $state<GatewayTraceCaptureConfig | null>(null);
  // A fresh page load is authoritative, so drop the override whenever the loaded record changes;
  // otherwise a stale local value would shadow what the server just sent.
  let lastLoadedGatewaySettings: GatewaySettingsRecord | null = null;
  $effect(() => {
    const record = data.gatewaySettings;
    if (record !== lastLoadedGatewaySettings) {
      lastLoadedGatewaySettings = record;
      confirmedTraceCapture = null;
    }
  });

  async function handleUpdateTraceCapture(next: GatewayTraceCaptureConfig): Promise<boolean> {
    observabilitySubmitting = true;
    try {
      const record = await updateGatewayObservability(apiClient.withProject(data.project.id), {
        traceCapture: next,
      });
      // Read back what the server stored rather than assuming `next` survived normalization.
      confirmedTraceCapture =
        gatewayConfig(record).observability?.traceCapture ?? defaultGatewayTraceCaptureConfig();
      // Edits apply as they are made, so success stays quiet; only failures need to interrupt.
      return true;
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Could not update request trace settings',
      );
      return false;
    } finally {
      observabilitySubmitting = false;
    }
  }

  function handleGatewaySwitch(enabled: boolean): void {
    if (gatewayStatusSubmitting) return;
    // No-op when the switch already matches the server-side state.
    if (enabled === gatewayEnabled) return;
    gatewaySwitchChecked = enabled;
    void handleToggleGatewayStatus();
  }

  async function handleToggleGatewayStatus(): Promise<void> {
    gatewayStatusSubmitting = true;
    try {
      const paused = !data.gatewaySettings?.enabled;
      if (paused) {
        await resumeGateway(apiClient.withProject(data.project.id));
        toast.success('AI Gateway resumed');
      } else {
        await pauseGateway(apiClient.withProject(data.project.id));
        toast.success('AI Gateway paused');
      }
      await invalidateAll();
    } catch (error) {
      gatewaySwitchChecked = gatewayEnabled;
      toast.error(error instanceof Error ? error.message : 'Could not update AI Gateway status');
    } finally {
      gatewayStatusSubmitting = false;
    }
  }

  async function handleDeleteGateway(): Promise<void> {
    removeSubmitting = true;
    try {
      await deleteGatewaySettings(apiClient.withProject(data.project.id));
      removeDialogOpen = false;
      toast.success('AI Gateway settings removed');
      await goto(workspaceProjectRoutes.providers(data.projectSlug));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not remove AI Gateway settings');
    } finally {
      removeSubmitting = false;
    }
  }

  const savedTraceCapture: GatewayTraceCaptureConfig = $derived(
    confirmedTraceCapture ??
      gatewayConfig(data.gatewaySettings).observability?.traceCapture ??
      defaultGatewayTraceCaptureConfig(),
  );

  function providerHasConnection(provider: ProviderRow): boolean {
    if (provider.managed) return true;
    return matrixKeysForProvider(provider.value).length > 0;
  }

  function routePrefix(option: GatewayProviderOption): string {
    return `${option.value}/`;
  }

  function providerHref(provider: string): string {
    return workspaceProjectRoutes.providerDetail(data.projectSlug, provider);
  }

  function providerStatus(provider: ProviderRow) {
    if (provider.managed) {
      return gatewayPaused
        ? { label: 'Paused', tone: 'muted' as const }
        : { label: 'Managed', tone: 'live' as const };
    }
    const hasConnection = providerHasConnection(provider);
    if (!hasConnection) {
      return { label: 'Not connected', tone: 'muted' as const };
    }
    if (gatewayPaused) {
      return { label: 'Paused', tone: 'muted' as const };
    }
    if (matrixReadyKeyCount(provider.value) > 0) {
      return { label: 'Live', tone: 'live' as const };
    }
    return { label: 'Needs key', tone: 'warning' as const };
  }

  function providerStatusDotClass(status: { tone: string }): string {
    if (status.tone === 'live') return 'bg-success';
    if (status.tone === 'warning') return 'bg-warning';
    return 'bg-muted-foreground/40';
  }

  const decisionModelCounts = $derived(
    family === 'decision'
      ? new Map(
          providerRows.map((provider) => [
            provider.value,
            buildDecisionModelRows({
              provider,
              keys: data.providerKeys.keys.filter((key) => key.provider === provider.value),
            }).length,
          ]),
        )
      : new Map<string, number>(),
  );

  function decisionModelCount(provider: ProviderRow): number {
    return decisionModelCounts.get(provider.value) ?? 0;
  }

  function decisionModelLabel(provider: ProviderRow): string {
    const count = decisionModelCount(provider);
    if (count > 0) return `${count} ${count === 1 ? 'model' : 'models'}`;
    return provider.value === 'systemone' || provider.providerKind === 'custom'
      ? 'Custom endpoint'
      : 'No models';
  }

  function keyStatus(key: MatrixKey): 'Ready' | 'Disabled' | 'Needs key' {
    if (!key.enabled) return 'Disabled';
    if (key.requiresCredential && key.enabledCredentialCount === 0) return 'Needs key';
    return 'Ready';
  }

  function keyStatusDotClass(key: MatrixKey): string {
    const status = keyStatus(key);
    if (status === 'Ready') return 'bg-success';
    if (status === 'Needs key') return 'bg-warning';
    return 'bg-muted-foreground/40';
  }

  function keyModelSummary(key: MatrixKey): string {
    const total = key.modelBindings.length;
    if (total === 0) return 'All models';
    const enabled = key.modelBindings.filter((binding) => binding.enabled).length;
    if (enabled === total) return `${total} ${total === 1 ? 'model' : 'models'}`;
    return `${enabled}/${total} models`;
  }

  function keyCoverageSummary(key: MatrixKey): string {
    const models = keyModelSummary(key);
    if (!key.enabled) return models;
    const endpoints = key.endpoints.filter((cell) => cell.status !== 'unsupported').length;
    return `${models} · ${endpoints} ${endpoints === 1 ? 'endpoint' : 'endpoints'}`;
  }

  function decisionKeyEndpoint(key: MatrixKey): string {
    const managed = managedKeyById.get(key.id);
    if (managed?.endpointConfig?.mode === 'exact-url') {
      return (
        managed.endpointConfig.endpointUrls.decisions ??
        Object.values(managed.endpointConfig.endpointUrls)[0] ??
        'No endpoint'
      );
    }
    if (managed?.endpointConfig?.mode === 'base-url') return managed.endpointConfig.baseUrl;
    return managed?.baseUrl ?? key.baseUrl ?? 'Provider default';
  }

  function matrixKeyIsReady(key: MatrixKey): boolean {
    return keyStatus(key) === 'Ready';
  }

  function matrixKeysForProvider(provider: string): MatrixKey[] {
    return familyMatrixKeys.filter((key: MatrixKey) => key.provider === provider);
  }

  function matrixReadyKeyCount(provider: string): number {
    return matrixKeysForProvider(provider).filter(matrixKeyIsReady).length;
  }

  function providerLabelFor(provider: string): string {
    return providerOptionsByValue.get(provider)?.label ?? provider;
  }
</script>

<svelte:head>
  <title>{family === 'decision' ? 'Decision models' : 'Providers'} · Provon</title>
</svelte:head>

    <!-- Toolbar: provider kind + provider health + gateway controls -->
    <PageToolbar
      showSearch={false}
      showFiltersToggle={false}
      showOverflowMenu={family === 'chat'}
    >
      {#snippet leading()}
        <ToolbarScrollTrack>
          <div class="flex h-9 min-w-max items-center gap-2">
            <ProvidersViewSwitch projectSlug={data.projectSlug} {family} />

            <StatusCount
              icon={Server}
              value={liveProviderCount}
              total={configuredProviderRows.length}
              ariaLabel={`${liveProviderCount} of ${configuredProviderRows.length} providers live`}
            />
          </div>
        </ToolbarScrollTrack>
      {/snippet}

      {#snippet actionsStart()}
        <div class="mr-1 flex h-7 shrink-0 items-center gap-2 px-1.5 text-label text-muted-foreground">
          <span class="max-sm:hidden">AI Gateway</span>
          <Switch
            checked={gatewaySwitchChecked}
            disabled={gatewayStatusSubmitting}
            size="sm"
            aria-label="AI Gateway routing"
            aria-busy={gatewayStatusSubmitting}
            onCheckedChange={handleGatewaySwitch}
          />
        </div>

        <!-- One instance at every width: hidden duplicates still portal their open content. -->
        {#if family === 'chat'}
          <RoutingControl
            bind:open={routingPopoverOpen}
            projectId={data.project.id}
            gatewaySettings={data.gatewaySettings}
            providerCatalog={data.providerCatalog}
            providerKeys={{ keys: familyManagedKeys, error: data.providerKeys.error }}
          />
        {/if}
        <TraceCaptureControl
          config={savedTraceCapture}
          submitting={observabilitySubmitting}
          onSave={handleUpdateTraceCapture}
        />
      {/snippet}

      {#snippet actions()}
        {#if family === 'chat'}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button {...props} type="button" variant="ghost" size="icon-lg" class="text-muted-foreground hover:text-foreground data-[state=open]:bg-muted" title="AI Gateway settings">
                  <MoreHorizontal class="size-3.5" />
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" class="w-48 rounded-md border-border">
              <DropdownMenu.Group>
                <DropdownMenu.Item variant="destructive" disabled={!canRemoveGatewaySettings} onclick={() => (removeDialogOpen = true)} class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label text-destructive hover:bg-accent hover:text-destructive focus:bg-accent! focus:text-destructive! focus:**:text-destructive!">
                  <Trash2 class="size-3.5" />
                  <span>Remove all settings</span>
                </DropdownMenu.Item>
              </DropdownMenu.Group>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
      {/snippet}

      {#snippet menuItems()}
        {#if family === 'chat'}
          <DropdownMenu.Item variant="destructive" disabled={!canRemoveGatewaySettings} onclick={() => (removeDialogOpen = true)} class="cursor-pointer gap-2 text-label text-destructive">
            <Trash2 class="size-3.5" />
            <span>Remove all settings</span>
          </DropdownMenu.Item>
        {/if}
      {/snippet}
    </PageToolbar>

    <div class="space-y-6">

      {#if configuredGroup.length > 0}
        <section>
          <div class="flex items-center justify-between gap-3">
            <h2 class="text-title font-medium">Configured</h2>
            {#if familyMatrixKeys.length > 0}
              <Segmented
                bind:value={configuredView}
                options={configuredViewOptions}
                ariaLabel="Configured view"
              />
            {:else}
              <span class="text-caption tabular-nums text-muted-foreground">
                {configuredGroup.length} {configuredGroup.length === 1 ? 'provider' : 'providers'}
              </span>
            {/if}
          </div>
          {#if configuredView === 'keys' && familyMatrixKeys.length > 0}
            <div class="mt-2 divide-y overflow-hidden rounded-2xl border border-border/60">
              {#each orderedFamilyKeys as key (key.id)}
                <a
                  href={providerHref(key.provider)}
                  class="group flex min-w-0 items-center gap-3 px-3 py-2.5 transition-colors hover:bg-card"
                >
                  <span class="flex min-w-0 flex-1 items-baseline gap-1.5">
                    <span class="truncate text-subhead font-medium">{key.displayName}</span>
                    <span class="shrink-0 text-caption text-muted-foreground">{providerLabelFor(key.provider)}</span>
                  </span>
                  {#if family === 'chat'}
                    <span class="hidden shrink-0 text-caption text-muted-foreground md:block">
                      {keyCoverageSummary(key)}
                    </span>
                  {:else}
                    <span
                      class="hidden max-w-56 shrink-0 truncate font-mono text-caption text-muted-foreground md:block"
                      title={decisionKeyEndpoint(key)}
                    >
                      {decisionKeyEndpoint(key)}
                    </span>
                    <span class="hidden shrink-0 text-caption text-muted-foreground md:block">
                      {keyModelSummary(key)}
                    </span>
                  {/if}
                  <span class="flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
                    <span class="size-1.5 rounded-full {keyStatusDotClass(key)}"></span>
                    {keyStatus(key)}
                  </span>
                  <ChevronRight class="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </a>
              {/each}
            </div>
          {:else}
            <div class="mt-2 grid gap-2 xl:grid-cols-2">
              {#each configuredGroup as provider (provider.value)}
                {@const status = providerStatus(provider)}
                {@const providerKeys = matrixKeysForProvider(provider.value)}
                {@const readyKeys = matrixReadyKeyCount(provider.value)}
                <a
                  href={providerHref(provider.value)}
                  class="group flex w-full min-w-0 items-center gap-3 rounded-2xl border border-border/60 p-2.5 pl-3 text-left transition-colors hover:bg-card"
                >
                  <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted dark:bg-white">
                    <img class="size-5" src={provider.iconHref} alt="" aria-hidden="true" />
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="flex min-w-0 items-center gap-2">
                      <span class="truncate text-subhead font-medium">{provider.label}</span>
                      <span class="inline-flex shrink-0 items-center gap-1 text-caption text-muted-foreground">
                        <span class="size-1.5 rounded-full {providerStatusDotClass(status)}"></span>
                        {status.label}
                      </span>
                    </span>
                  </span>
                  <span class="ml-auto flex shrink-0 items-center gap-3 text-caption text-muted-foreground">
                    {#if providerKeys.length > 0}
                      <span class="max-sm:hidden">{readyKeys}/{providerKeys.length} keys ready</span>
                    {/if}
                    {#if family === 'chat'}
                      <code class="hidden rounded bg-muted/60 px-1.5 py-0.5 font-mono text-micro sm:inline">{routePrefix(provider)}</code>
                    {:else}
                      <span class="max-sm:hidden">{decisionModelLabel(provider)}</span>
                    {/if}
                    <ChevronRight class="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </span>
                </a>
              {/each}
            </div>
          {/if}
        </section>
      {/if}

      {#if unconfiguredGroup.length > 0}
        <section>
          <div class="flex items-baseline justify-between gap-3">
            <h2 class="text-title font-medium">Not connected</h2>
            <span class="text-caption tabular-nums text-muted-foreground">
              {unconfiguredGroup.length} {unconfiguredGroup.length === 1 ? 'provider' : 'providers'}
            </span>
          </div>
          <div class="mt-2 grid gap-2 xl:grid-cols-2">
            {#each unconfiguredGroup as provider (provider.value)}
              <a
                href={providerHref(provider.value)}
                class="group flex w-full min-w-0 items-center gap-3 rounded-2xl border border-border/60 p-2.5 pl-3 text-left transition-colors hover:bg-card"
              >
                <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted dark:bg-white">
                  <img class="size-5" src={provider.iconHref} alt="" aria-hidden="true" />
                </span>
                <span class="min-w-0 flex-1 truncate text-subhead font-medium">{provider.label}</span>
                <span class="ml-auto flex shrink-0 items-center gap-3 text-caption text-muted-foreground">
                  {#if family === 'chat'}
                    <code class="hidden rounded bg-muted/60 px-1.5 py-0.5 font-mono text-micro sm:inline">{routePrefix(provider)}</code>
                  {:else}
                    <span class="max-sm:hidden">{decisionModelLabel(provider)}</span>
                  {/if}
                  <ChevronRight class="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </span>
              </a>
            {/each}
          </div>
        </section>
      {/if}

    </div>

{#if family === 'chat'}
  <!-- Remove all settings confirmation -->
  <AlertDialog.Root bind:open={removeDialogOpen}>
    <AlertDialog.Content class="rounded-md border-border">
      <AlertDialog.Header>
        <AlertDialog.Title>Remove all AI Gateway settings?</AlertDialog.Title>
        <AlertDialog.Description>
          This permanently deletes every provider connection, encrypted API key, and routing tree for
          this project. Requests through the AI Gateway will fail until you reconnect a provider. This
          action cannot be undone.
        </AlertDialog.Description>
      </AlertDialog.Header>
      <div class="rounded-lg border border-border bg-muted/40 p-4 text-label text-muted-foreground">
        <div>
          Configured providers:
          <span class="text-foreground">{configuredProviderRows.length}</span>
        </div>
      </div>
      <AlertDialog.Footer>
        <AlertDialog.Cancel>Keep settings</AlertDialog.Cancel>
        <Button
          type="button"
          variant="destructive"
          class="h-8 rounded-md text-label font-medium shadow-none"
          disabled={removeSubmitting}
          onclick={() => handleDeleteGateway()}
        >
          {removeSubmitting ? 'Removing...' : 'Remove all settings'}
        </Button>
      </AlertDialog.Footer>
    </AlertDialog.Content>
  </AlertDialog.Root>
{/if}
