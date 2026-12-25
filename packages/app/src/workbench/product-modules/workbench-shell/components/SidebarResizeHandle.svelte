<script lang="ts">
  import * as Sidebar from '$lib/components/ui/sidebar/index.js';
  import {
    resolveSidebarDrag,
    setSidebarWidth,
    sidebarResizing,
    sidebarWidth,
    type SidebarDragOutcome,
  } from '../sidebar-width';

  const sidebar = Sidebar.useSidebar();

  function handlePointerdown(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();

    const startX = event.clientX;
    const startWidth = $sidebarWidth;
    let outcome: SidebarDragOutcome | null = null;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    sidebarResizing.set(true);

    function handlePointerMove(moveEvent: PointerEvent): void {
      outcome = resolveSidebarDrag(startWidth, startX, moveEvent.clientX);
      sidebarWidth.set(outcome.previewWidth);
    }

    function stopResize(commit: boolean): void {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      sidebarResizing.set(false);

      if (!commit || outcome === null) {
        sidebarWidth.set(startWidth);
        return;
      }
      if (outcome.closing) {
        sidebarWidth.set(startWidth);
        sidebar.setOpen(false);
        return;
      }
      setSidebarWidth(outcome.previewWidth);
    }

    function handlePointerUp(): void {
      stopResize(true);
    }

    function handlePointerCancel(): void {
      stopResize(false);
    }

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
  }
</script>

{#if sidebar.open}
  <button
    type="button"
    data-slot="sidebar-resize-handle"
    aria-label="Resize sidebar"
    title="Drag to resize; drag fully left to collapse"
    onpointerdown={handlePointerdown}
    class="fixed inset-y-0 left-(--sidebar-width) z-(--z-overlay) hidden w-2 -translate-x-1/2 cursor-col-resize touch-none appearance-none select-none border-0 bg-transparent p-0 after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] after:-translate-x-1/2 after:transition-colors hover:after:bg-sidebar-border active:after:bg-sidebar-border focus-visible:after:bg-primary focus-visible:outline-none md:block"
  ></button>
{/if}
