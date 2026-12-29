<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import type { WidgetDefinition } from '@provon/observability/dashboards/definition';
  import { Button } from '$lib/components/ui/button';
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import QueryWidgetEditor from './QueryWidgetEditor.svelte';
  import SearchWidgetEditor from './SearchWidgetEditor.svelte';
  import SystemTopologyWidgetEditor from './SystemTopologyWidgetEditor.svelte';

  let {
    widget = $bindable(),
    onClose,
  } = $props<{
    widget: WidgetDefinition;
    onClose: () => void;
  }>();

  const title = $derived(
    widget.kind === 'search'
      ? 'Configure session search'
      : widget.kind === 'system-topology'
        ? 'Configure system map'
        : 'Configure widget',
  );
</script>

<ResizableDetailDrawer
  {onClose}
  hideCloseButton
  initialFocus="content"
  initialWidth={416}
  minWidth={360}
  resizeHandleLabel="Resize widget configuration"
>
  <div class="flex min-h-0 flex-1 flex-col">
    <header class="flex h-12 shrink-0 items-center justify-between gap-3 px-4">
      <h2 class="truncate text-body font-semibold text-foreground">{title}</h2>
      <Button
        variant="ghost"
        size="icon"
        onclick={onClose}
        class="size-8 shrink-0 text-muted-foreground"
        title="Close settings"
        aria-label="Close settings"
      >
        <X class="size-4" />
      </Button>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-2 pb-5 [scrollbar-gutter:stable]">
      {#if widget.kind === 'search'}
        <SearchWidgetEditor bind:widget />
      {:else if widget.kind === 'system-topology'}
        <SystemTopologyWidgetEditor bind:widget />
      {:else}
        <QueryWidgetEditor bind:widget />
      {/if}
    </div>
  </div>
</ResizableDetailDrawer>
