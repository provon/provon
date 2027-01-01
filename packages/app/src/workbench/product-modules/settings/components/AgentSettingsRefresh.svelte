<script lang="ts">
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import { Button } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';
  import type { AgentSettingsInventory } from '../agent-settings-inventory.svelte';

  let { inventory, label }: { inventory: AgentSettingsInventory; label: string } = $props();
  const pending = $derived(inventory.providers.pending || inventory.devices.pending);
  const checkedAt = $derived(
    !inventory.providers.failed && !inventory.devices.failed
      ? Math.min(inventory.providers.checkedAt ?? 0, inventory.devices.checkedAt ?? 0)
      : 0,
  );
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
</script>

{#if checkedAt}
  <span class="text-label text-muted-foreground">
    Checked <time datetime={new Date(checkedAt).toISOString()}>{time.format(checkedAt)}</time>
  </span>
{/if}
<Button
  variant="outline"
  size="icon-sm"
  aria-label={label}
  title={label}
  aria-busy={pending}
  disabled={pending}
  onclick={() => inventory.refresh()}
>
  <RefreshCw class={cn('size-4', pending && 'motion-safe:animate-spin')} aria-hidden="true" />
</Button>
