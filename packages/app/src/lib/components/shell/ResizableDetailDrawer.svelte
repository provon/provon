<script lang="ts">
  import { onDestroy, onMount, type Snippet } from 'svelte';
  import * as Sheet from '$lib/components/ui/sheet';
  import { Button } from '$lib/components/ui/button';
  import X from '@lucide/svelte/icons/x';

  type Side = 'top' | 'right' | 'bottom' | 'left';

  let {
    onClose,
    initialWidth = 1200,
    minWidth = 400,
    maxWidthInset = 50,
    side = 'right',
    showOverlay = false,
    showCloseButton = false,
    hideCloseButton = false,
    initialFocus = 'first',
    resizeHandleLabel = 'Resize detail drawer',
    contentClass = '',
    children,
  } = $props<{
    onClose: () => void;
    initialWidth?: number;
    minWidth?: number;
    maxWidthInset?: number;
    side?: Side;
    showOverlay?: boolean;
    showCloseButton?: boolean;
    hideCloseButton?: boolean;
    initialFocus?: 'first' | 'content';
    resizeHandleLabel?: string;
    contentClass?: string;
    children: Snippet;
  }>();

  let drawerWidth = $state(1200);
  let maxResizeWidth = $state(1200);
  let isResizing = $state(false);
  let initializedWidth = $state(false);
  let contentRef = $state<HTMLDivElement | null>(null);

  const supportsHorizontalResize = $derived(side === 'right' || side === 'left');
  const resizeHandleSideClass = $derived(side === 'left' ? 'right-0' : 'left-0');
  const resizeHighlightClass = $derived(
    side === 'left'
      ? 'rounded-r-2xl shadow-[inset_-2px_0_0_0_var(--primary)]'
      : 'rounded-l-2xl shadow-[inset_2px_0_0_0_var(--primary)]',
  );

  $effect(() => {
    if (initializedWidth) return;
    drawerWidth = initialWidth;
    maxResizeWidth = Math.max(minWidth, initialWidth);
    initializedWidth = true;
  });

  function updateMaxResizeWidth(): void {
    maxResizeWidth = Math.max(minWidth, window.innerWidth - maxWidthInset);
    if (drawerWidth > maxResizeWidth) drawerWidth = maxResizeWidth;
  }

  function setDrawerWidth(width: number): void {
    drawerWidth = Math.min(Math.max(width, minWidth), maxResizeWidth);
  }

  function cleanupResizeListeners(): void {
    document.removeEventListener('pointermove', handlePointermove);
    document.removeEventListener('pointerup', handlePointerup);
    document.removeEventListener('pointercancel', handlePointerup);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.documentElement.style.userSelect = '';
  }

  function handlePointerdown(event: PointerEvent): void {
    if (!supportsHorizontalResize) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    isResizing = true;
    document.addEventListener('pointermove', handlePointermove);
    document.addEventListener('pointerup', handlePointerup);
    document.addEventListener('pointercancel', handlePointerup);
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';
    document.documentElement.style.userSelect = 'none';
  }

  function handlePointermove(event: PointerEvent): void {
    if (!isResizing || !supportsHorizontalResize) return;
    event.preventDefault();
    const nextWidth = side === 'left' ? event.clientX : window.innerWidth - event.clientX;
    setDrawerWidth(nextWidth);
  }

  function handlePointerup(): void {
    isResizing = false;
    cleanupResizeListeners();
  }

  function handleOpenAutoFocus(event: Event): void {
    if (initialFocus !== 'content') return;
    event.preventDefault();
    contentRef?.focus({ preventScroll: true });
  }

  onMount(() => {
    updateMaxResizeWidth();
    window.addEventListener('resize', updateMaxResizeWidth);

    return () => {
      window.removeEventListener('resize', updateMaxResizeWidth);
    };
  });

  onDestroy(() => {
    if (isResizing) cleanupResizeListeners();
  });
</script>

<Sheet.Root open={true} onOpenChange={(open) => { if (!open) onClose(); }}>
  <Sheet.Content
    bind:ref={contentRef}
    class={`!max-w-none p-0 flex flex-col gap-0 overflow-hidden shadow-2xl transition-none ${contentClass}`}
    style={supportsHorizontalResize ? `width: ${drawerWidth}px;` : undefined}
    {side}
    {showCloseButton}
    {showOverlay}
    onOpenAutoFocus={handleOpenAutoFocus}
  >
    {#if onClose && !hideCloseButton}
      <Button
        variant="ghost"
        size="icon"
        class="absolute top-3 right-3 z-50 size-8 text-muted-foreground hover:text-foreground"
        onclick={onClose}
        aria-label="Close drawer"
      >
        <X class="size-4" />
      </Button>
    {/if}
    {#if supportsHorizontalResize}
      <button
        type="button"
        tabindex="-1"
        aria-hidden="true"
        draggable="false"
        class={`peer absolute ${resizeHandleSideClass} top-0 bottom-0 w-2 cursor-ew-resize z-50 select-none touch-none appearance-none border-0 bg-transparent p-0`}
        onpointerdown={handlePointerdown}
        title={resizeHandleLabel}
      ></button>
      <span
        aria-hidden="true"
        class={`pointer-events-none absolute inset-0 z-40 ${resizeHighlightClass} transition-opacity duration-200 ${isResizing ? 'opacity-100' : 'opacity-0 peer-hover:opacity-50'}`}
      ></span>
    {/if}

    {@render children()}
  </Sheet.Content>
</Sheet.Root>
