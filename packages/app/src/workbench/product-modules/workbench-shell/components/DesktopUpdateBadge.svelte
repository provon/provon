<script lang="ts">
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { useSidebar } from '$lib/components/ui/sidebar/context.svelte.js';
  import { updateBadgeCopy } from '$lib/desktop-updates';
  import { desktopUpdateSource } from '$lib/desktop-updates.svelte';

  const source = desktopUpdateSource();
  const sidebar = useSidebar();
  const collapsed = $derived(sidebar.state === 'collapsed');
  const copy = $derived(source && collapsed ? updateBadgeCopy(source) : null);
</script>

{#if source && copy}
  <Tooltip.Provider delayDuration={300}>
    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <span
            {...props}
            role="img"
            aria-label={copy.label}
            data-slot="desktop-update-badge"
            class="absolute end-1 top-1 size-1.5 rounded-full bg-info"
          ></span>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="right" sideOffset={6} class="whitespace-pre-line text-caption">
        {copy.detail}
      </Tooltip.Content>
    </Tooltip.Root>
  </Tooltip.Provider>
{/if}
