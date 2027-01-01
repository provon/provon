<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Monitor from '@lucide/svelte/icons/monitor';
  import type { OrganizationSettings } from '@provon/api/workbench/api-types';
  import { hasPermission } from '@provon/auth/access/permissions';
  import { toast } from 'svelte-sonner';
  import SettingsGroup from '$lib/components/shell/SettingsGroup.svelte';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import * as Collapsible from '$lib/components/ui/collapsible';
  import * as Select from '$lib/components/ui/select';
  import { desktopAgentDefinition } from '$lib/desktop-agents/catalog';
  import { cn } from '$lib/utils';
  import {
    agentDevices,
    agentProviderLabel,
    agentProviders,
    agentSettingsHref,
    findAgentProvider,
    localStartableAgents,
    type AgentDevice,
    type AgentDeviceAgent,
  } from '../agent-settings';
  import type { AgentSettingsInventory } from '../agent-settings-inventory.svelte';
  import AgentRunnerDetails from './AgentRunnerDetails.svelte';
  import AgentSettingsRefresh from './AgentSettingsRefresh.svelte';
  import ConnectAgentsAction from './ConnectAgentsAction.svelte';
  import StartLocalAgentRunnerAction from './StartLocalAgentRunnerAction.svelte';
  import StopLocalAgentRunnerAction from './StopLocalAgentRunnerAction.svelte';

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
  const provider = $derived(findAgentProvider(providerId));
  const devices = $derived(inventory.devices.data);
  const providers = $derived(inventory.providers.data);
  const deviceGroups = $derived(
    agentDevices(
      devices,
      providers?.runners ?? [],
      provider?.id ?? null,
      inventory.localDeviceId,
    ),
  );
  const localAgents = $derived(
    localStartableAgents({
      connections: devices,
      runners: providers?.runners ?? [],
      localDeviceId: inventory.localDeviceId,
      locallyConnectedAgents: inventory.localConnectedAgents,
      disabledProviders: providers?.disabledProviders ?? [],
    }),
  );
  const dateTime = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  let removal = $state<AgentDevice | null>(null);
  let removeOpen = $state(false);
  const removing = $derived(inventory.disconnectingDevice !== null);
  const completeInventory = $derived(devices !== null && providers !== null);
  const checking = $derived(
    (devices === null && !inventory.devices.failed) ||
      (providers === null && !inventory.providers.failed),
  );

  function navigate(event: MouseEvent, href: string): void {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    onNavigate(href);
  }

  function changeFilter(value: string): void {
    if (value === (provider?.id ?? 'all')) return;
    onNavigate(agentSettingsHref(organization.slug, 'devices', findAgentProvider(value)?.id));
  }

  function startableAgents(device: AgentDevice): string[] {
    if (!device.local) return [];
    return localStartableAgents({
      connections: device.connections,
      runners: device.runners,
      localDeviceId: device.id,
      locallyConnectedAgents: inventory.localConnectedAgents,
      disabledProviders: providers?.disabledProviders ?? [],
    });
  }

  function agentStatus(agent: AgentDeviceAgent): string {
    const parts: string[] = [];
    if (agent.connections.length) parts.push('Interactive connected');
    if (agent.runners.length) {
      const online = agent.runners.filter((runner) => runner.online).length;
      parts.push(
        agent.runners.length === 1
          ? `Task runner ${online ? 'online' : 'offline'}`
          : `${online} of ${agent.runners.length} task runners online`,
      );
      if (agent.runners.some((runner) => !runner.accepting_tasks)) {
        parts.push('Not accepting tasks');
      }
    } else if (findAgentProvider(agent.id)?.launch) {
      parts.push('No task runner');
    }
    if (providers?.disabledProviders.includes(agent.id)) parts.push('Dispatch paused');
    return parts.join(' · ');
  }

  function removalScope(device: AgentDevice): string {
    const desktop = device.connections.length;
    const runners = device.runners.length;
    if (desktop && runners) {
      return `${desktop} desktop ${desktop === 1 ? 'connection' : 'connections'} and ${runners} task ${runners === 1 ? 'runner' : 'runners'}`;
    }
    if (desktop) return `${desktop} desktop ${desktop === 1 ? 'connection' : 'connections'}`;
    return `${runners} task ${runners === 1 ? 'runner' : 'runners'}`;
  }

  async function removeDevice(): Promise<void> {
    const device = removal;
    if (!canManage || !device || removing) return;
    try {
      await inventory.disconnect(device.id);
      removeOpen = false;
      toast.success(`${device.name} was disconnected.`);
    } catch {
      inventory.refresh(true);
      toast.error('Could not disconnect this device. Try again.');
    }
  }
</script>

<SettingsSection
  title="Devices"
  description="Manage each computer's interactive agent connections, task runners, and launch configuration."
  {actions}
>
  <Select.Root type="single" value={provider?.id ?? 'all'} onValueChange={changeFilter}>
    <Select.Trigger size="sm" aria-label="Filter devices by provider" class="w-fit max-w-full">
      {provider ? agentProviderLabel(provider) : 'All providers'}
    </Select.Trigger>
    <Select.Content class="z-(--z-popover)">
      <Select.Item value="all" label="All providers">All providers</Select.Item>
      {#each agentProviders as agent (agent.id)}
        <Select.Item value={agent.id} label={agentProviderLabel(agent)}>{agentProviderLabel(agent)}</Select.Item>
      {/each}
    </Select.Content>
  </Select.Root>

  <SettingsGroup title={provider ? `${agentProviderLabel(provider)} devices` : 'Agent devices'}>
    {#if inventory.providers.failed || inventory.devices.failed}
      <p class="text-body text-muted-foreground" role="status">
        Could not refresh device status.{#if completeInventory} Showing the last reported inventory.{/if}
      </p>
    {/if}

    {#if deviceGroups.length}
      <div class="grid gap-2">
        {#each deviceGroups as device (device.id)}
          {@const startable = startableAgents(device)}
          <div class="-mx-2 min-w-0 rounded-lg px-2 py-3 transition-colors hover:bg-muted/40">
            <div class="flex min-w-0 items-start gap-3">
              <Monitor class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div class="min-w-0 flex-1 space-y-3">
                <div class="space-y-2">
                  <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                    <div class="min-w-0">
                      <p class="wrap-break-word text-body font-medium">{device.name}</p>
                      <p class="text-label text-muted-foreground">
                        {#if device.local}This computer · {/if}
                        {device.connections.length} desktop {device.connections.length === 1 ? 'connection' : 'connections'} · {device.runners.length} task {device.runners.length === 1 ? 'runner' : 'runners'}
                      </p>
                      {#if device.lastUsedAt !== null}
                        <p class="text-label text-muted-foreground">
                          Desktop credentials last used <time datetime={new Date(device.lastUsedAt).toISOString()}>{dateTime.format(device.lastUsedAt)}</time>
                        </p>
                      {/if}
                    </div>
                    <div class="flex flex-wrap items-center justify-end gap-2">
                      {#if canManage && device.local && device.online}
                        <StopLocalAgentRunnerAction {inventory} deviceName={device.name} />
                      {/if}
                      {#if canManage && startable.length}
                        <StartLocalAgentRunnerAction {inventory} agents={startable} />
                      {/if}
                      {#if canManage}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={removing || inventory.devices.failed || inventory.providers.failed}
                          aria-label={`Disconnect ${device.name}`}
                          onclick={() => {
                            removal = device;
                            removeOpen = true;
                          }}
                        >
                          Disconnect
                        </Button>
                      {/if}
                    </div>
                  </div>
                </div>

                <ul aria-label={`Agents on ${device.name}`} class="space-y-1">
                  {#each device.agents as agent (agent.id)}
                    {@const definition = desktopAgentDefinition(agent.id)}
                    <li>
                      <Collapsible.Root>
                        <Collapsible.Trigger class="group flex w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-md py-1 text-left text-label text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                          <ChevronRight class="size-3.5 shrink-0 transition-transform duration-150 group-aria-expanded:rotate-90" aria-hidden="true" />
                          <span
                            aria-hidden="true"
                            class={cn(
                              'size-1.5 shrink-0 rounded-full',
                              agent.runners.some((runner) => runner.online) && !inventory.providers.failed
                                ? 'bg-success'
                                : 'bg-muted-foreground/50',
                            )}
                          ></span>
                          {#if definition.icon}
                            <img src={definition.icon} alt="" class="size-3.5 shrink-0 rounded-sm dark:bg-white" />
                          {/if}
                          <span class="font-medium text-foreground">{agentProviderLabel(definition)}</span>
                          <span>· {agentStatus(agent)}</span>
                        </Collapsible.Trigger>
                        <Collapsible.Content>
                          {#if agent.runners.length}
                            {#each agent.runners as runner (runner.id)}
                              <AgentRunnerDetails {runner} agentLabel={agentProviderLabel(definition)} {canManage} {inventory} />
                            {/each}
                          {:else}
                            <p class="mt-2 pb-2 pl-7 text-label text-muted-foreground">
                              Interactive connection registered. No task runner is registered for this agent.
                            </p>
                          {/if}
                          {#if findAgentProvider(agent.id)}
                            {@const href = agentSettingsHref(organization.slug, 'providers', agent.id)}
                            <div class="pb-2 pl-7">
                              <Button {href} onclick={(event) => navigate(event, href)} variant="link" size="sm" class="h-auto gap-1 px-0 text-label text-muted-foreground hover:text-foreground">
                                Provider settings <ChevronRight class="size-3.5" aria-hidden="true" />
                              </Button>
                            </div>
                          {/if}
                        </Collapsible.Content>
                      </Collapsible.Root>
                    </li>
                  {/each}
                </ul>
              </div>
            </div>
          </div>
        {/each}
      </div>
    {:else if checking}
      <p class="text-body text-muted-foreground" role="status">Checking devices…</p>
    {:else if !completeInventory}
      <p class="text-body text-muted-foreground" role="alert">
        Could not load the complete device inventory. Refresh to try again.
      </p>
    {:else}
      <div class="space-y-3 text-body text-muted-foreground" role="status">
        <p>
          {provider
            ? `No devices have ${agentProviderLabel(provider)} connected or registered.`
            : 'No devices yet. Set up an agent or start a runner on this computer.'}
        </p>
        <div class="flex flex-wrap items-center gap-2">
          {#if canManage && localAgents.length}
            <StartLocalAgentRunnerAction {inventory} agents={localAgents} />
          {/if}
          <ConnectAgentsAction organizationId={organization.id} organizationName={organization.name} {canManage} {provider} />
          {#if provider}
            <Button size="sm" variant="ghost" onclick={() => onNavigate(agentSettingsHref(organization.slug, 'devices'))}>Show all devices</Button>
          {/if}
        </div>
      </div>
    {/if}
  </SettingsGroup>
</SettingsSection>

{#snippet actions()}
  <AgentSettingsRefresh {inventory} label="Refresh device status" />
  {#if deviceGroups.length}
    <ConnectAgentsAction organizationId={organization.id} organizationName={organization.name} {canManage} {provider} />
  {/if}
{/snippet}

<AlertDialog.Root bind:open={removeOpen}>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>Disconnect {removal?.name}?</AlertDialog.Title>
      <AlertDialog.Description>
        {#if removal}
          This revokes the credentials for {removalScope(removal)} on this device. Desktop agents and task runners will be disconnected.
          {#if removal.runners.length}
            Running tasks may lose progress updates after their runner credentials are revoked.
          {/if}
        {/if}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={removing}>Cancel</AlertDialog.Cancel>
      <Button type="button" variant="destructive" disabled={removing} aria-busy={removing} onclick={() => void removeDevice()}>
        Disconnect device
      </Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
