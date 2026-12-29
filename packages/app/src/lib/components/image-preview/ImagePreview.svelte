<script lang="ts">
  import { untrack } from 'svelte';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import X from '@lucide/svelte/icons/x';
  import ZoomIn from '@lucide/svelte/icons/zoom-in';
  import ZoomOut from '@lucide/svelte/icons/zoom-out';
  import * as Dialog from '$lib/components/ui/dialog';
  import { cn } from '$lib/utils';
  import type { ImagePreviewItem } from './image-preview';

  const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;
  const MIN_ZOOM = 0.5;
  const MAX_ZOOM = 5;

  let {
    items,
    initialIndex = 0,
    onClose,
  }: {
    items: readonly ImagePreviewItem[];
    initialIndex?: number;
    onClose: () => void;
  } = $props();

  function clampIndex(next: number, count: number): number {
    if (count <= 0) return 0;
    return Math.min(Math.max(0, next), count - 1);
  }

  let index = $state(untrack(() => clampIndex(initialIndex, items.length)));
  let zoom = $state(1);
  let pan = $state({ x: 0, y: 0 });
  let viewportEl = $state<HTMLDivElement | null>(null);
  let imageEl = $state<HTMLImageElement | null>(null);
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchStart: {
    distance: number;
    zoom: number;
    panX: number;
    panY: number;
    midX: number;
    midY: number;
  } | null = null;
  let dragStart: {
    pointerId: number;
    x: number;
    y: number;
    panX: number;
    panY: number;
  } | null = null;
  let backdropPointerId: number | null = null;
  let moveDistance = 0;

  const current = $derived(items[index] ?? null);
  const canStep = $derived(items.length > 1);
  const zoomOutDisabled = $derived(zoom <= MIN_ZOOM);
  const zoomInDisabled = $derived(zoom >= MAX_ZOOM);

  function closePreview(): void {
    onClose();
  }

  function resetZoom(): void {
    zoom = 1;
    pan = { x: 0, y: 0 };
  }

  function step(delta: number): void {
    const count = items.length;
    if (count === 0) return;
    index = (index + delta + count) % count;
    resetZoom();
  }

  function clampPan(x: number, y: number, nextZoom: number): { x: number; y: number } {
    const viewport = viewportEl;
    const image = imageEl;
    if (!viewport || !image) return { x, y };
    const style = getComputedStyle(viewport);
    const availableWidth = Math.max(
      0,
      viewport.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight),
    );
    const availableHeight = Math.max(
      0,
      viewport.clientHeight -
        Number.parseFloat(style.paddingTop) -
        Number.parseFloat(style.paddingBottom),
    );
    const maxX = Math.max(0, (image.offsetWidth * nextZoom - availableWidth) / 2);
    const maxY = Math.max(0, (image.offsetHeight * nextZoom - availableHeight) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, x)),
      y: Math.min(maxY, Math.max(-maxY, y)),
    };
  }

  function focalFromClient(clientX: number, clientY: number): { x: number; y: number } {
    const rect = viewportEl?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: clientX - rect.left - rect.width / 2,
      y: clientY - rect.top - rect.height / 2,
    };
  }

  function setZoom(next: number, focal?: { x: number; y: number }): void {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    if (clamped <= 1) {
      zoom = clamped;
      pan = { x: 0, y: 0 };
      return;
    }
    let nextPan = pan;
    if (focal) {
      const ratio = clamped / zoom;
      nextPan = {
        x: focal.x - (focal.x - pan.x) * ratio,
        y: focal.y - (focal.y - pan.y) * ratio,
      };
    }
    zoom = clamped;
    pan = clampPan(nextPan.x, nextPan.y, clamped);
  }

  function zoomByStep(delta: number): void {
    if (delta > 0) {
      const next = ZOOM_STEPS.find((stepZoom) => stepZoom > zoom);
      setZoom(next ?? MAX_ZOOM);
    } else {
      const previous = [...ZOOM_STEPS].reverse().find((stepZoom) => stepZoom < zoom);
      setZoom(previous ?? MIN_ZOOM);
    }
  }

  function handlePointerDown(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    moveDistance = 0;
    backdropPointerId = event.target === event.currentTarget ? event.pointerId : null;
    const viewport = viewportEl;
    if (!viewport) return;
    viewport.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size >= 2) {
      startPinch();
      return;
    }
    dragStart = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      panX: pan.x,
      panY: pan.y,
    };
  }

  function startPinch(): void {
    const points = [...pointers.values()];
    const first = points[0];
    const second = points[1];
    const rect = viewportEl?.getBoundingClientRect();
    if (!first || !second || !rect) return;
    const midX = (first.x + second.x) / 2;
    const midY = (first.y + second.y) / 2;
    pinchStart = {
      distance: Math.hypot(first.x - second.x, first.y - second.y) || 1,
      zoom,
      panX: pan.x,
      panY: pan.y,
      midX: midX - rect.left - rect.width / 2,
      midY: midY - rect.top - rect.height / 2,
    };
    dragStart = null;
    backdropPointerId = null;
  }

  function handlePointerMove(event: PointerEvent): void {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    moveDistance += Math.hypot(event.clientX - previous.x, event.clientY - previous.y);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.size >= 2 && pinchStart) {
      const points = [...pointers.values()];
      const first = points[0];
      const second = points[1];
      const rect = viewportEl?.getBoundingClientRect();
      if (!first || !second || !rect) return;
      const distance = Math.hypot(first.x - second.x, first.y - second.y) || 1;
      const nextZoom = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, pinchStart.zoom * (distance / pinchStart.distance)),
      );
      const ratio = nextZoom / pinchStart.zoom;
      const midX = (first.x + second.x) / 2 - rect.left - rect.width / 2;
      const midY = (first.y + second.y) / 2 - rect.top - rect.height / 2;
      const nextPanX = midX - (pinchStart.midX - pinchStart.panX) * ratio;
      const nextPanY = midY - (pinchStart.midY - pinchStart.panY) * ratio;
      zoom = nextZoom;
      pan = nextZoom <= 1 ? { x: 0, y: 0 } : clampPan(nextPanX, nextPanY, nextZoom);
      event.preventDefault();
      return;
    }

    if (
      pointers.size === 1 &&
      dragStart &&
      dragStart.pointerId === event.pointerId &&
      zoom > 1
    ) {
      pan = clampPan(
        dragStart.panX + (event.clientX - dragStart.x),
        dragStart.panY + (event.clientY - dragStart.y),
        zoom,
      );
      event.preventDefault();
    }
  }

  function handlePointerUp(event: PointerEvent): void {
    if (!pointers.has(event.pointerId)) return;
    const backdropClick = backdropPointerId === event.pointerId && moveDistance <= 4;
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinchStart = null;
    if (pointers.size === 1) {
      const remaining = [...pointers.entries()][0];
      if (remaining) {
        const [pointerId, point] = remaining;
        dragStart = {
          pointerId,
          x: point.x,
          y: point.y,
          panX: pan.x,
          panY: pan.y,
        };
      }
    } else if (pointers.size === 0) {
      dragStart = null;
      backdropPointerId = null;
    }
    if (backdropClick) closePreview();
  }

  function handleWheel(event: WheelEvent): void {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const factor = Math.min(2, Math.max(0.5, Math.exp(-event.deltaY * 0.012)));
    setZoom(zoom * factor, focalFromClient(event.clientX, event.clientY));
  }

  function handleDoubleClick(event: MouseEvent): void {
    event.preventDefault();
    if (zoom > 1) {
      resetZoom();
      return;
    }
    setZoom(2, focalFromClient(event.clientX, event.clientY));
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      step(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      step(1);
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomByStep(1);
    } else if (event.key === '-') {
      event.preventDefault();
      zoomByStep(-1);
    } else if (event.key === '0') {
      event.preventDefault();
      resetZoom();
    }
  }
</script>

<Dialog.Root
  open={current !== null}
  onOpenChange={(open) => {
    if (!open) closePreview();
  }}
>
  {#if current}
    <Dialog.Content
      showCloseButton={false}
      data-image-preview
      overlayClass="bg-background/70 supports-backdrop-filter:backdrop-blur-lg"
      class="top-0 left-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col items-center justify-center gap-0 rounded-none border-0 bg-transparent p-0 shadow-none! sm:max-w-none"
      onkeydown={handleKeydown}
    >
      <Dialog.Title class="sr-only">{current.filename ?? 'Image preview'}</Dialog.Title>

      <button
        type="button"
        class="absolute top-4 right-4 z-10 inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-popover text-popover-foreground shadow-overlay transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        aria-label="Close image preview"
        title="Close (Esc)"
        onclick={closePreview}
      >
        <X class="size-4" aria-hidden="true" />
      </button>

      <!-- svelte-ignore a11y_no_static_element_interactions - the preview viewport handles pinch, pan, wheel, and double-click zoom gestures; keyboard controls and Escape live on the dialog. -->
      <div
        bind:this={viewportEl}
        class="flex min-h-0 w-full flex-1 touch-none items-center justify-center overflow-hidden px-6 pt-16 pb-20 select-none"
        onpointerdown={handlePointerDown}
        onpointermove={handlePointerMove}
        onpointerup={handlePointerUp}
        onpointercancel={handlePointerUp}
        onwheel={handleWheel}
        ondblclick={handleDoubleClick}
      >
        <img
          bind:this={imageEl}
          src={current.url}
          alt={current.filename ?? 'Image preview'}
          draggable="false"
          style="transform: translate3d({pan.x}px, {pan.y}px, 0) scale({zoom})"
          class={cn(
            'block max-h-[calc(100dvh-9rem)] max-w-[calc(100vw-3rem)] rounded-lg object-contain shadow-overlay',
            zoom > 1 && 'cursor-grab active:cursor-grabbing',
          )}
        />
      </div>

      <div class="absolute bottom-5 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-border bg-popover p-1 text-popover-foreground shadow-overlay">
        <button
          type="button"
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
          aria-label="Previous image"
          title="Previous image (←)"
          disabled={!canStep}
          onclick={() => step(-1)}
        >
          <ChevronLeft class="size-4" aria-hidden="true" />
        </button>
        <span class="px-1.5 text-caption tabular-nums text-muted-foreground">
          {index + 1} / {items.length}
        </span>
        <button
          type="button"
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
          aria-label="Next image"
          title="Next image (→)"
          disabled={!canStep}
          onclick={() => step(1)}
        >
          <ChevronRight class="size-4" aria-hidden="true" />
        </button>
        <span class="mx-1 h-4 w-px bg-border" aria-hidden="true"></span>
        <button
          type="button"
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
          aria-label="Zoom out"
          title="Zoom out (-)"
          disabled={zoomOutDisabled}
          onclick={() => zoomByStep(-1)}
        >
          <ZoomOut class="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="h-7 min-w-12 rounded-full px-1.5 text-caption tabular-nums text-foreground transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          aria-label="Reset zoom"
          title="Reset zoom (0)"
          onclick={resetZoom}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
          aria-label="Zoom in"
          title="Zoom in (+)"
          disabled={zoomInDisabled}
          onclick={() => zoomByStep(1)}
        >
          <ZoomIn class="size-4" aria-hidden="true" />
        </button>
      </div>
    </Dialog.Content>
  {/if}
</Dialog.Root>
