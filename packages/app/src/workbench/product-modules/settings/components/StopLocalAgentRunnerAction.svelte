<script lang="ts">
  import Square from '@lucide/svelte/icons/square';
  import { toast } from 'svelte-sonner';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import { getDesktopHost } from '$lib/desktop-host';
  import type { AgentSettingsInventory } from '../agent-settings-inventory.svelte';

  let {
    inventory,
    deviceName,
  }: {
    inventory: AgentSettingsInventory;
    deviceName: string;
  } = $props();
  const runner = getDesktopHost()?.taskRunner;
  let open = $state(false);

  async function stop(): Promise<void> {
    try {
      await inventory.stopLocalRunner();
      open = false;
      toast.success('The local runner stopped. Status has been refreshed.');
    } catch {
      toast.error('Could not stop the local runner. Check the runner log and try again.');
    }
  }
</script>

{#if runner?.stop}
  <Button size="sm" variant="outline" disabled={inventory.stoppingRunner} onclick={() => (open = true)}>
    <Square class="size-3.5" aria-hidden="true" />
    Stop runner
  </Button>
  <AlertDialog.Root bind:open>
    <AlertDialog.Content class="z-(--z-popover)">
      <AlertDialog.Header>
        <AlertDialog.Title>Stop the runner on {deviceName}?</AlertDialog.Title>
        <AlertDialog.Description>
          This stops the runner and every run currently executing in it on this computer.
        </AlertDialog.Description>
      </AlertDialog.Header>
      <AlertDialog.Footer>
        <AlertDialog.Cancel disabled={inventory.stoppingRunner}>Cancel</AlertDialog.Cancel>
        <Button type="button" variant="destructive" disabled={inventory.stoppingRunner} aria-busy={inventory.stoppingRunner} onclick={() => void stop()}>
          Stop runner
        </Button>
      </AlertDialog.Footer>
    </AlertDialog.Content>
  </AlertDialog.Root>
{/if}
