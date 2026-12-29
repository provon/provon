<script lang="ts">
  import {
    clampTaskColumnWidth,
    resolveTaskColumnDrag,
    type TaskColumnSide,
  } from './task-column-widths';

  let {
    width,
    min,
    max,
    side,
    label,
    onResize,
    onCommit,
  }: {
    width: number;
    min: number;
    max: number;
    side: TaskColumnSide;
    label: string;
    onResize: (width: number) => void;
    onCommit: (width: number) => void;
  } = $props();

  function handlePointerdown(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    let latest = startWidth;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    function handlePointerMove(moveEvent: PointerEvent): void {
      latest = resolveTaskColumnDrag(startWidth, startX, moveEvent.clientX, { min, max, side });
      onResize(latest);
    }

    function stopResize(commit: boolean): void {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      if (commit) onCommit(latest);
      else onResize(startWidth);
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

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 48 : 16;
    const direction = event.key === 'ArrowRight' ? step : -step;
    const delta = side === 'start' ? direction : -direction;
    const next = clampTaskColumnWidth(width + delta, min, max);
    if (next === width) return;
    onResize(next);
    onCommit(next);
  }
</script>

<button
  type="button"
  aria-label={label}
  title={label}
  onpointerdown={handlePointerdown}
  onkeydown={handleKeydown}
  class="group relative z-20 -mx-[3.5px] flex w-2 shrink-0 cursor-col-resize touch-none appearance-none items-center justify-center border-0 bg-transparent p-0 select-none focus-visible:outline-none"
>
  <span
    class="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover:bg-primary/50 group-focus-visible:bg-primary/70 group-active:bg-primary"
    aria-hidden="true"
  ></span>
</button>
