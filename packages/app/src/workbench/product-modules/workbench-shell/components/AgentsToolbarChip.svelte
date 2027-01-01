<script lang="ts">
  import Monitor from '@lucide/svelte/icons/monitor';
  import ToolbarChip from '$lib/components/shell/ToolbarChip.svelte';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { desktopAgentsChipSummary } from '$lib/desktop-agents/catalog';
  import { getDesktopHost, type DesktopAgentConnection } from '$lib/desktop-host';
  import { activeOrganization } from '$lib/workspace/state';

  const desktopHost = getDesktopHost();
  let connections = $state<DesktopAgentConnection[]>([]);
  const summary = $derived(desktopAgentsChipSummary(connections));

  async function openAgentManager(): Promise<void> {
    if (!desktopHost) return;
    await desktopHost.openAgentManager($activeOrganization?.id);
  }

  $effect(() => {
    const host = desktopHost;
    if (!host?.agentConnections) return;
    let active = true;
    let receivedUpdate = false;
    const stop = host.onAgentConnectionsChanged?.((next) => {
      if (!active) return;
      receivedUpdate = true;
      connections = next;
    });
    void host.agentConnections().then(
      (next) => {
        if (active && !receivedUpdate) connections = next;
      },
      () => {
        // Local connections are optional metadata; keep the neutral chip when unreadable.
      },
    );
    return () => {
      active = false;
      stop?.();
    };
  });
</script>

{#if desktopHost}
  <Tooltip.Provider delayDuration={300}>
    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <ToolbarChip
            {...props}
            label="Agents"
            priority="normal"
            fitContent
            class="shrink-0"
            aria-label={summary.label}
            onclick={() => void openAgentManager()}
          >
            {#snippet icon()}
              {#if summary.visible.length === 0}
                <Monitor class="size-3.5" />
              {:else}
                <span class="flex items-center" aria-hidden="true">
                  {#each summary.visible as agent, index (agent.definition.id)}
                    <span
                      class="flex size-4 items-center justify-center rounded-sm bg-background ring-2 ring-background dark:bg-white {index > 0
                        ? '-ml-1.5'
                        : ''}"
                    >
                      {#if agent.definition.icon}
                        <img src={agent.definition.icon} alt="" class="size-3.5" />
                      {:else}
                        <Monitor class="size-3 text-muted-foreground" />
                      {/if}
                    </span>
                  {/each}
                  {#if summary.overflow > 0}
                    <span class="ml-0.5 text-micro font-semibold text-muted-foreground">
                      +{summary.overflow}
                    </span>
                  {/if}
                </span>
              {/if}
            {/snippet}
          </ToolbarChip>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">
        {summary.label}
      </Tooltip.Content>
    </Tooltip.Root>
  </Tooltip.Provider>
{/if}
