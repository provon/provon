<script lang="ts">
  import Play from '@lucide/svelte/icons/play';
  import { toast } from 'svelte-sonner';
  import { Button } from '$lib/components/ui/button';
  import { getDesktopHost } from '$lib/desktop-host';
  import type { AgentSettingsInventory } from '../agent-settings-inventory.svelte';

  let {
    inventory,
    agents,
  }: {
    inventory: AgentSettingsInventory;
    agents: readonly string[];
  } = $props();
  const runner = getDesktopHost()?.taskRunner;

  async function start(): Promise<void> {
    try {
      if (await inventory.startLocalRunner(agents)) {
        toast.success('Task runners are ready on this computer.');
      } else {
        toast.info('Still waiting for runner status. Refresh or check the runner log on this computer.');
      }
    } catch {
      toast.error('Could not start the local runner. Check the runner log and try again.');
    }
  }
</script>

{#if runner}
  <Button size="sm" variant="outline" disabled={inventory.startingRunner} aria-busy={inventory.startingRunner} onclick={() => void start()}>
    <Play class="size-4" aria-hidden="true" />
    Start runner
  </Button>
{/if}
