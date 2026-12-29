<script lang="ts">
  import * as Sidebar from '$lib/components/ui/sidebar/index.js';
  import Icon from '$lib/components/ui/icon/Icon.svelte';
  import type { SidebarPrimaryAction } from '../navigation-types';
  import DesktopUpdateBadge from './DesktopUpdateBadge.svelte';

  let { primaryAction }: { primaryAction?: SidebarPrimaryAction } = $props();

  const sidebar = Sidebar.useSidebar();
  const visible = $derived(sidebar.state === 'collapsed' || sidebar.isMobile);
  const seatButtonClass =
    'pointer-events-auto relative flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground';
</script>

{#if visible}
  <div
    data-slot="sidebar-reopen-row"
    data-window-drag
    class="pointer-events-none sticky top-0 z-20 flex min-h-12 shrink-0 items-center gap-2 px-3"
  >
    <Sidebar.Trigger
      class={seatButtonClass}
      aria-label="Open sidebar"
    >
      {#snippet badge()}
        <DesktopUpdateBadge />
      {/snippet}
    </Sidebar.Trigger>
    {#if primaryAction}
      <a
        data-slot="sidebar-seat-primary-action"
        href={primaryAction.href}
        class={seatButtonClass}
        aria-label={primaryAction.label}
        title={primaryAction.label}
        onclick={() => sidebar.setOpenMobile(false)}
      >
        <Icon icon={primaryAction.icon} class="size-4 shrink-0" />
      </a>
    {/if}
  </div>
{/if}
