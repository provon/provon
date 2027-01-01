<script lang="ts">
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Info from '@lucide/svelte/icons/info';
  import type { OrganizationSettings } from '@provon/api/workbench/api-types';
  import { hasPermission } from '@provon/auth/access/permissions';
  import { toast } from 'svelte-sonner';
  import SettingsGroup from '$lib/components/shell/SettingsGroup.svelte';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import { Button } from '$lib/components/ui/button';
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import { Switch } from '$lib/components/ui/switch';
  import { cn } from '$lib/utils';
  import {
    agentProviderLabel,
    agentProviderStatus,
    agentProviders,
    agentSettingsHref,
    findAgentProvider,
  } from '../agent-settings';
  import type { AgentSettingsInventory } from '../agent-settings-inventory.svelte';
  import AgentSettingsRefresh from './AgentSettingsRefresh.svelte';
  import ConnectAgentsAction from './ConnectAgentsAction.svelte';

  let {
    organization,
    inventory,
    providerId,
    onNavigate,
  }: {
    organization: OrganizationSettings;
    inventory: AgentSettingsInventory;
    providerId: string | null;
    onNavigate: (href: string) => void;
  } = $props();

  const canManage = $derived(hasPermission(organization.role, 'organization:update'));
  const devices = $derived(inventory.devices.data);
  const providers = $derived(inventory.providers.data);
  const rows = $derived(
    agentProviders.map((provider) => ({
      provider,
      label: agentProviderLabel(provider),
      status: agentProviderStatus(provider, devices, providers),
    })),
  );
  let search = $state('');
  let providerView = $state<'configured' | 'all'>('configured');
  let defaultProviderId = $state<string | null>(null);
  const query = $derived(search.trim().toLowerCase());
  const visibleRows = $derived(
    rows.filter(
      ({ label, provider, status }) =>
        (providerView === 'all' || status.configured) &&
        (label.toLowerCase().includes(query) || provider.id.includes(query)),
    ),
  );
  const configuredCount = $derived(rows.filter(({ status }) => status.configured).length);
  const explicitProvider = $derived(findAgentProvider(providerId));
  const selected = $derived(
    explicitProvider ??
      findAgentProvider(defaultProviderId) ??
      rows.find(({ status }) => status.configured)?.provider ??
      agentProviders[0]!,
  );
  const status = $derived(agentProviderStatus(selected, devices, providers));
  const label = $derived(agentProviderLabel(selected));
  const devicesHref = $derived(agentSettingsHref(organization.slug, 'devices', selected.id));
  const listHref = $derived(agentSettingsHref(organization.slug, 'providers'));

  $effect(() => {
    if (explicitProvider && !agentProviderStatus(explicitProvider, devices, providers).configured) {
      providerView = 'all';
    }
  });

  $effect(() => {
    if (
      defaultProviderId ||
      (!providers && !inventory.providers.failed) ||
      (!devices && !inventory.devices.failed)
    )
      return;
    defaultProviderId =
      rows.find(({ status }) => status.active)?.provider.id ??
      rows.find(({ status }) => status.configured)?.provider.id ??
      agentProviders[0]?.id ??
      null;
  });

  function navigate(event: MouseEvent, href: string): void {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    onNavigate(href);
  }

  async function setEnabled(enabled: boolean): Promise<void> {
    if (inventory.savingProvider !== null || inventory.providers.failed || !canManage) return;
    try {
      await inventory.setDispatch(selected.id, enabled);
    } catch {
      toast.error('Could not update task dispatch. Try again.');
    }
  }

  function interactiveStatus(): string {
    if (status.connections === null) {
      return inventory.devices.failed ? 'Status unavailable' : 'Checking…';
    }
    const value = status.connections.length
      ? `${status.connections.length} connected`
      : 'No connections';
    return inventory.devices.failed ? `Last reported: ${value}` : value;
  }

  function runnerStatus(): string {
    if (!selected.launch) return 'Not supported';
    if (!providers) return inventory.providers.failed ? 'Status unavailable' : 'Checking…';
    const value = status.runners.length
      ? `${status.online.length} of ${status.runners.length} online`
      : 'No runners';
    return inventory.providers.failed ? `Last reported: ${value}` : value;
  }

  function dispatchStatus(): string {
    if (status.enabled === null) {
      return inventory.providers.failed ? 'Status unavailable' : 'Checking…';
    }
    const value = status.dispatchPaused ? 'Yes' : 'No';
    return inventory.providers.failed ? `Last reported: ${value}` : value;
  }

  function interactiveListStatus(row: (typeof rows)[number]): string {
    if (row.status.connections === null) return 'Interactive connections: checking';
    return `Interactive connections: ${row.status.connections.length}`;
  }

  function runnerListStatus(row: (typeof rows)[number]): string {
    if (!row.provider.launch) return 'Tasks runners: not supported';
    if (!providers) return 'Tasks runners: checking';
    const runners = `Tasks runners: ${row.status.online.length}/${row.status.runners.length} online`;
    return row.status.dispatchPaused ? `${runners} · Dispatch paused` : runners;
  }
</script>

<SettingsSection
  title="Agent providers"
  description="Connect coding agents, inspect interactive and task availability, and manage dispatch."
  {actions}
>
  <div class="@container">
    <div class="grid gap-6 @lg:grid-cols-[210px_minmax(0,1fr)] @lg:gap-8">
      <div class={cn('min-w-0 space-y-2', explicitProvider && 'hidden @lg:block')}>
        <SearchInput
          bind:value={search}
          size="sm"
          aria-label="Search providers"
          placeholder="Search providers"
        />
        <div class="flex items-center gap-1" aria-label="Provider list view">
          <Button
            size="sm"
            variant={providerView === 'configured' ? 'secondary' : 'ghost'}
            aria-pressed={providerView === 'configured'}
            onclick={() => (providerView = 'configured')}
          >
            Configured <span class="text-muted-foreground">{configuredCount}</span>
          </Button>
          <Button
            size="sm"
            variant={providerView === 'all' ? 'secondary' : 'ghost'}
            aria-pressed={providerView === 'all'}
            onclick={() => (providerView = 'all')}
          >
            All <span class="text-muted-foreground">{agentProviders.length}</span>
          </Button>
        </div>
        {#if visibleRows.length}
          <nav aria-label="Agent providers" class="grid max-h-[min(500px,55dvh)] gap-0.5 overflow-y-auto p-0.5">
            {#each visibleRows as row (row.provider.id)}
              {@const href = agentSettingsHref(organization.slug, 'providers', row.provider.id)}
              {@const active = row.provider.id === selected.id}
              <a
                {href}
                aria-current={active ? 'page' : undefined}
                onclick={(event) => navigate(event, href)}
                class={cn(
                  'flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset hover:bg-muted/40',
                  active && '@lg:bg-muted',
                )}
              >
                <img src={`/icons/${row.provider.icon}.svg`} alt="" class="size-6 shrink-0 rounded-sm p-0.5 dark:bg-white" />
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-body font-medium" title={row.label}>{row.label}</span>
                  <span class="block truncate text-label text-muted-foreground" title={interactiveListStatus(row)}>
                    {interactiveListStatus(row)}
                  </span>
                  <span class="block truncate text-label text-muted-foreground" title={runnerListStatus(row)}>
                    {runnerListStatus(row)}
                  </span>
                </span>
                <ChevronRight class={cn('size-3.5 shrink-0 text-muted-foreground', !active && '@lg:invisible')} aria-hidden="true" />
              </a>
            {/each}
          </nav>
        {:else}
          <div class="space-y-2 px-2 py-3 text-label text-muted-foreground" role="status">
            <p>{query ? 'No providers match your search.' : 'No configured agents yet.'}</p>
            {#if providerView === 'configured' && !query}
              <Button variant="link" size="sm" class="h-auto px-0" onclick={() => (providerView = 'all')}>
                Browse all agents
              </Button>
            {/if}
          </div>
        {/if}
      </div>

      {#key selected.id}
        <div class={cn('min-w-0 flex-col gap-6 @lg:flex', explicitProvider ? 'flex' : 'hidden')}>
          <Button href={listHref} onclick={(event) => navigate(event, listHref)} size="sm" variant="ghost" class="w-fit @lg:hidden">
            <ChevronLeft class="size-4" aria-hidden="true" />
            Agent providers
          </Button>

          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-3">
              <img src={`/icons/${selected.icon}.svg`} alt="" class="size-9 shrink-0 rounded-md bg-muted p-2 dark:bg-white" />
              <h3 class="min-w-0 text-subhead font-medium">{label}</h3>
            </div>
            <ConnectAgentsAction organizationId={organization.id} organizationName={organization.name} {canManage} provider={selected} />
          </div>

          <SettingsGroup title="Status">
            <dl class="text-body">
              <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                <dt>Interactive connections</dt>
                <dd class="text-muted-foreground">{interactiveStatus()}</dd>
              </div>
              <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                <dt>Tasks runners</dt>
                <dd class="text-muted-foreground">{runnerStatus()}</dd>
              </div>
              {#if selected.launch}
                <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                  <dt>Dispatch paused</dt>
                  <dd class="text-muted-foreground">{dispatchStatus()}</dd>
                </div>
              {/if}
            </dl>
            {#if !selected.launch}
              <p class="flex items-start gap-2 text-label text-muted-foreground">
                <Info class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                Supports interactive sessions only.
              </p>
            {/if}
            {#if status.configured}
              <Button href={devicesHref} onclick={(event) => navigate(event, devicesHref)} size="sm" variant="link" class="h-auto w-fit gap-1 px-0" aria-label={`View devices for ${label}`}>
                View devices <ChevronRight class="size-4" aria-hidden="true" />
              </Button>
            {/if}
          </SettingsGroup>

          {#if selected.launch}
            <SettingsGroup title="Task dispatch">
              <div class="flex items-start justify-between gap-4 py-3">
                <div class="min-w-0">
                  <p class="text-body font-medium">Allow task dispatch</p>
                  <p class="mt-0.5 text-label text-muted-foreground">
                    Applies to new and queued {label} tasks across the workspace. Each runner also has its own Accept new tasks setting.
                    {#if !canManage} Workspace admins can change this setting.{/if}
                  </p>
                  {#if inventory.providers.failed}
                    <p class="mt-1 text-label text-muted-foreground">Could not refresh dispatch settings. Refresh to try again.</p>
                  {/if}
                </div>
                {#if status.enabled !== null}
                  <Switch
                    bind:checked={() => status.enabled === true, (checked) => void setEnabled(checked)}
                    disabled={!canManage || inventory.savingProvider !== null || inventory.providers.failed}
                    aria-busy={inventory.savingProvider === selected.id}
                    aria-label={`Task dispatch for ${label}`}
                  />
                {/if}
              </div>
            </SettingsGroup>
          {/if}
        </div>
      {/key}
    </div>
  </div>
</SettingsSection>

{#snippet actions()}
  <AgentSettingsRefresh {inventory} label="Refresh provider status" />
{/snippet}
