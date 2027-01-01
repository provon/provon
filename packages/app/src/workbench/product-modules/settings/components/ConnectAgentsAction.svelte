<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import Copy from '@lucide/svelte/icons/copy';
  import Plus from '@lucide/svelte/icons/plus';
  import type { AgentCatalogEntry } from '@provon/agent-catalog';
  import { toast } from 'svelte-sonner';
  import { page } from '$app/state';
  import { configuredBrowserApiOrigin } from '$lib/api/origin';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import * as Select from '$lib/components/ui/select';
  import * as Tabs from '$lib/components/ui/tabs';
  import { getDesktopHost } from '$lib/desktop-host';
  import {
    agentCliLoginCommand,
    agentProviderLabel,
    agentProviders,
    connectAgentCommand,
    findAgentProvider,
  } from '../agent-settings';

  let {
    organizationId,
    organizationName,
    canManage,
    provider,
  }: {
    organizationId: string;
    organizationName: string;
    canManage: boolean;
    provider?: AgentCatalogEntry;
  } = $props();
  const desktopHost = getDesktopHost();
  const loginCommand = $derived(agentCliLoginCommand(configuredBrowserApiOrigin() || page.url.origin));
  let method = $state('desktop');
  let chosenProviderId = $state('');
  const selectedProvider = $derived(provider ?? findAgentProvider(chosenProviderId));
  let opening = $state(false);

  async function openConnections(): Promise<void> {
    if (!desktopHost || opening) return;
    opening = true;
    try {
      await desktopHost.openAgentManager(organizationId);
    } catch {
      toast.error('Could not open Agents on This Computer.');
    } finally {
      opening = false;
    }
  }

  async function copyCommand(command: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(command);
      toast.success('Command copied.');
    } catch {
      toast.error('Could not copy the command. Select and copy it manually.');
    }
  }
</script>

<Dialog.Root
  onOpenChange={(open) => {
    if (!open) {
      chosenProviderId = '';
      method = 'desktop';
    }
  }}
>
  <Dialog.Trigger>
    {#snippet child({ props })}
      <Button {...props} size="sm" variant="outline">
        <Plus class="size-4" aria-hidden="true" />
        Set up agent
      </Button>
    {/snippet}
  </Dialog.Trigger>
  <Dialog.Content class="z-(--z-popover) max-h-[85dvh] overflow-y-auto sm:max-w-lg">
    <Dialog.Header class="pr-5">
      <Dialog.Title>{provider ? `Set up ${agentProviderLabel(provider)}` : 'Set up agent'}</Dialog.Title>
      <Dialog.Description>Choose how to set up the computer you want to use with {organizationName}.</Dialog.Description>
    </Dialog.Header>
    <Tabs.Root bind:value={method} class="gap-4">
      <Tabs.List aria-label="Setup method">
        <Tabs.Trigger value="desktop">Provon Desktop</Tabs.Trigger>
        <Tabs.Trigger value="terminal">Terminal</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="desktop" class="space-y-3 text-body">
        <p class="text-muted-foreground">
          On the computer you want to use, open <strong class="font-medium text-foreground">Agents on This Computer</strong> in Provon Desktop.
          Select {organizationName} and connect {provider ? agentProviderLabel(provider) : 'an installed agent'}.
        </p>
        {#if desktopHost && canManage}
          <Button size="sm" variant="outline" disabled={opening} aria-busy={opening} onclick={() => void openConnections()}>
            Open Desktop setup
          </Button>
        {/if}
      </Tabs.Content>
      <Tabs.Content value="terminal" class="space-y-3 text-body">
        <p class="text-muted-foreground">
          Install the Provon CLI on that computer. Sign in and choose a project in {organizationName}.
        </p>
        {@render commandRow(loginCommand, 'Copy CLI sign-in command')}
        {#if !provider}
          <Select.Root type="single" bind:value={chosenProviderId}>
            <Select.Trigger size="sm" aria-label="Agent to connect" class="w-full">
              {selectedProvider ? agentProviderLabel(selectedProvider) : 'Choose an agent'}
            </Select.Trigger>
            <Select.Content class="z-(--z-popover)">
              {#each agentProviders as agent (agent.id)}
                <Select.Item value={agent.id} label={agentProviderLabel(agent)}>
                  <img src={`/icons/${agent.icon}.svg`} alt="" class="size-4 rounded-sm dark:bg-white" />
                  {agentProviderLabel(agent)}
                </Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        {/if}
        {#if selectedProvider}
          {@render commandRow(connectAgentCommand(selectedProvider, organizationId), 'Copy agent installation command')}
        {/if}
        {#if selectedProvider?.launch}
          <p class="text-muted-foreground">Start the runner to let the computer receive tasks.</p>
          {@render commandRow('provon runner start', 'Copy runner start command')}
        {/if}
      </Tabs.Content>
    </Tabs.Root>
    <Dialog.Footer>
      <Button size="sm" variant="outline" href="https://docs.provon.dev/get-started/install" target="_blank" rel="noreferrer">
        Installation guide
        <ArrowUpRight class="size-4" aria-hidden="true" />
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

{#snippet commandRow(command: string, copyLabel: string)}
  <div class="flex items-center gap-2 rounded-md bg-muted py-1 pr-1 pl-3">
    <code class="min-w-0 flex-1 wrap-break-word font-mono text-label">{command}</code>
    <Button variant="ghost" size="icon-sm" aria-label={copyLabel} title={copyLabel} onclick={() => void copyCommand(command)}>
      <Copy class="size-4" aria-hidden="true" />
    </Button>
  </div>
{/snippet}
