<script lang="ts">
  import LayoutGrid from '@lucide/svelte/icons/layout-grid';
  import PanelLeft from '@lucide/svelte/icons/panel-left';
  import { cn } from '$lib/utils';
  import {
    navigationLayout,
    setNavigationLayout,
    type NavigationLayout,
  } from '../navigation-layout';

  const layoutOptions: {
    value: NavigationLayout;
    label: string;
    icon: typeof LayoutGrid;
  }[] = [
    { value: 'launcher', label: 'Grid', icon: LayoutGrid },
    { value: 'sidebar', label: 'Sidebar', icon: PanelLeft },
  ];
</script>

<div
  class="flex h-8 gap-1 rounded-full border border-border/80 bg-muted p-0.5"
  role="group"
  aria-label="Navigation layout"
>
  {#each layoutOptions as option (option.value)}
    <button
      type="button"
      class={cn(
        'flex h-full w-7 items-center justify-center rounded-full border border-transparent text-muted-foreground transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30',
        $navigationLayout === option.value
          ? 'border-border bg-card text-foreground shadow-xs'
          : 'hover:bg-card/60 hover:text-foreground active:bg-card/80',
      )}
      aria-label={`Use ${option.label.toLowerCase()} navigation layout`}
      aria-pressed={$navigationLayout === option.value}
      title={option.label}
      onclick={() => setNavigationLayout(option.value)}
    >
      <option.icon class="size-3.5" />
    </button>
  {/each}
</div>
