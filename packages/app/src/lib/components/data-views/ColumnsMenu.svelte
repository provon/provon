<script lang="ts">
  import { flip } from 'svelte/animate';
  import { cn } from '$lib/utils';
  import { Badge } from '$lib/components/ui/badge';
  import { Button, type ButtonSize, type ButtonVariant } from '$lib/components/ui/button';
  import ToolbarChip from '$lib/components/shell/ToolbarChip.svelte';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import Check from '@lucide/svelte/icons/check';
  import Columns3 from '@lucide/svelte/icons/columns-3';
  import GripVertical from '@lucide/svelte/icons/grip-vertical';
  import {
    SHADOW_ITEM_MARKER_PROPERTY_NAME,
    dragHandle,
    dragHandleZone,
    type DndEvent,
  } from 'svelte-dnd-action';

  type TooltipHoverProps = {
    onpointerenter?: (event: PointerEvent) => void;
    onpointerleave?: (event: PointerEvent) => void;
  };

  type ColumnsMenuColumn = {
    id: string;
    label: string;
    defaultVisible?: boolean;
  };

  type ColumnsMenuDndColumn = ColumnsMenuColumn & {
    [SHADOW_ITEM_MARKER_PROPERTY_NAME]?: boolean;
  };

  const columnDndFlipDurationMs = 140;
  const columnDndZoneType = `columns-menu-${Math.random().toString(36).slice(2)}`;

  let {
    columns,
    visibleColumnIds = $bindable([]),
    columnOrderIds = $bindable([]),
    buttonVariant = 'outline',
    buttonSize = 'sm',
    buttonClass = 'h-8 shrink-0 gap-1.5 rounded-md text-label font-medium shadow-none',
    labelClass = 'hidden sm:inline',
    badgeClass = 'px-1.5 py-0 font-normal sm:ml-1',
    /** When set, render an icon+text ToolbarChip (container-query collapsible). */
    label = undefined,
    onReset,
  }: {
    columns: ColumnsMenuColumn[];
    visibleColumnIds?: string[];
    columnOrderIds?: string[];
    buttonVariant?: ButtonVariant;
    /** Icon-only sizes hide the label and count, leaving the tooltip to name it. */
    buttonSize?: ButtonSize;
    buttonClass?: string;
    labelClass?: string;
    badgeClass?: string;
    /** Provide a label to opt into the responsive ToolbarChip trigger. */
    label?: string;
    onReset?: () => void;
  } = $props();

  const iconOnly = $derived(String(buttonSize).startsWith('icon'));

  let dndColumns = $state<ColumnsMenuDndColumn[]>([]);
  let isColumnDndActive = $state(false);

  // Icon-only mode composes a hover tooltip around the dropdown trigger. Its
  // open state is controlled so it stays hidden while the menu is open and
  // reopens deterministically when the menu is dismissed while the pointer is
  // still parked on the button (bits-ui's tooltip otherwise latches its
  // pointer-opened state and cannot reopen without a leave/enter cycle).
  let menuOpen = $state(false);
  let tooltipOpen = $state(false);
  let triggerHovered = $state(false);
  let triggerEl: HTMLElement | null = null;
  let lastPointer: { x: number; y: number } | null = null;

  // While a modal dropdown is open, bits-ui marks the layer behind it
  // pointer-events:none, which sends the trigger a spurious pointerleave and
  // blinds it until the menu closes. Track the pointer at window level so the
  // reopen check can fall back to a geometric hit test.
  $effect(() => {
    const track = (event: PointerEvent) => {
      lastPointer = { x: event.clientX, y: event.clientY };
    };
    window.addEventListener('pointermove', track, true);
    return () => window.removeEventListener('pointermove', track, true);
  });

  function pointerIsOverTrigger(): boolean {
    if (triggerHovered) return true;
    if (!triggerEl || !lastPointer) return false;
    const rect = triggerEl.getBoundingClientRect();
    return (
      lastPointer.x >= rect.left &&
      lastPointer.x <= rect.right &&
      lastPointer.y >= rect.top &&
      lastPointer.y <= rect.bottom
    );
  }

  $effect(() => {
    if (!menuOpen && pointerIsOverTrigger()) tooltipOpen = true;
  });

  const visibleColumnIdSet = $derived(new Set(visibleColumnIds));
  const orderedColumns = $derived(resolveOrderedColumns(columns, columnOrderIds));
  const renderedColumns: ColumnsMenuDndColumn[] = $derived(isColumnDndActive ? dndColumns : orderedColumns);

  function toggleColumn(id: string): void {
    if (visibleColumnIdSet.has(id)) {
      if (visibleColumnIds.length === 1) return;
      visibleColumnIds = visibleColumnIds.filter((columnId) => columnId !== id);
      return;
    }

    visibleColumnIds = [...visibleColumnIds, id];
  }

  function resetColumnPreferences(): void {
    visibleColumnIds = columns.filter((column) => column.defaultVisible !== false).map((column) => column.id);
    columnOrderIds = columns.map((column) => column.id);
    onReset?.();
  }

  function resolveOrderedColumns(sourceColumns: ColumnsMenuColumn[], orderedIds: string[]): ColumnsMenuColumn[] {
    const columnById = new Map(sourceColumns.map((column) => [column.id, column]));
    const seen = new Set<string>();
    const resolved: ColumnsMenuColumn[] = [];

    for (const columnId of orderedIds) {
      const column = columnById.get(columnId);
      if (!column || seen.has(columnId)) continue;
      resolved.push(column);
      seen.add(columnId);
    }

    for (const column of sourceColumns) {
      if (seen.has(column.id)) continue;
      resolved.push(column);
    }

    return resolved;
  }

  function stopColumnDragHandleClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  function handleColumnDndConsider(event: CustomEvent<DndEvent<ColumnsMenuDndColumn>>): void {
    dndColumns = event.detail.items;
    isColumnDndActive = true;
  }

  function handleColumnDndFinalize(event: CustomEvent<DndEvent<ColumnsMenuDndColumn>>): void {
    const columnById = new Map(columns.map((column) => [column.id, column]));
    const seen = new Set<string>();
    const nextColumnOrderIds: string[] = [];

    for (const item of event.detail.items) {
      if (!columnById.has(item.id) || seen.has(item.id)) continue;
      nextColumnOrderIds.push(item.id);
      seen.add(item.id);
    }

    for (const column of orderedColumns) {
      if (seen.has(column.id)) continue;
      nextColumnOrderIds.push(column.id);
    }

    columnOrderIds = nextColumnOrderIds;
    dndColumns = resolveOrderedColumns(columns, nextColumnOrderIds);
    isColumnDndActive = false;
  }
</script>

{#snippet menuContent()}
  <DropdownMenu.Content align="end" class="z-(--z-popover) w-64 overflow-hidden rounded-lg border-border bg-popover p-0">
    <div class="max-h-[320px] overflow-y-auto overscroll-contain bg-popover p-1.5">
      <DropdownMenu.Label class="px-2 py-1.5 text-label font-medium">Toggle columns</DropdownMenu.Label>
      <DropdownMenu.Separator class="my-1" />
      <div
        use:dragHandleZone={{
          items: renderedColumns,
          flipDurationMs: columnDndFlipDurationMs,
          type: columnDndZoneType,
          morphDisabled: true,
          dropFromOthersDisabled: true,
          zoneTabIndex: -1,
          zoneItemTabIndex: -1,
          delayTouchStart: true,
          useCursorForDetection: true,
          dropTargetStyle: {},
          dropTargetClasses: [],
        }}
        onconsider={handleColumnDndConsider}
        onfinalize={handleColumnDndFinalize}
      >
        {#each renderedColumns as column (column.id)}
          <div
            data-column-id={column.id}
            data-is-dnd-shadow-item-hint={column[SHADOW_ITEM_MARKER_PROPERTY_NAME] || undefined}
            animate:flip={{ duration: columnDndFlipDurationMs }}
            class={cn(
              'group flex min-h-8 items-center gap-2 rounded-md px-1.5 py-1 text-label transition-[background-color,box-shadow,opacity] duration-150 ease-out',
              'hover:bg-sidebar-accent hover:text-foreground',
              column[SHADOW_ITEM_MARKER_PROPERTY_NAME] &&
                'pointer-events-none bg-transparent shadow-none hover:bg-transparent'
            )}
          >
            {#if column[SHADOW_ITEM_MARKER_PROPERTY_NAME]}
              <div class="h-7 flex-1 rounded-sm border border-dashed border-border/80 bg-muted/40" aria-hidden="true"></div>
            {:else}
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={visibleColumnIdSet.has(column.id)}
                class="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onclick={() => toggleColumn(column.id)}
              >
                <span class={cn(
                  'flex size-4 shrink-0 items-center justify-center rounded border text-background transition-colors',
                  visibleColumnIdSet.has(column.id)
                    ? 'border-primary bg-primary'
                    : 'border-border bg-background'
                )}>
                  {#if visibleColumnIdSet.has(column.id)}
                    <Check class="size-3" strokeWidth={3} />
                  {/if}
                </span>
                <span class={cn('min-w-0 truncate', !visibleColumnIdSet.has(column.id) && 'text-muted-foreground')}>
                  {column.label}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Drag ${column.label} column`}
                title="Drag to reorder"
                class="flex size-7 shrink-0 touch-none cursor-grab items-center justify-center rounded-md text-muted-foreground opacity-70 outline-none transition-opacity hover:bg-sidebar-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing sm:opacity-0 sm:group-hover:opacity-100"
                use:dragHandle
                onclick={stopColumnDragHandleClick}
              >
                <GripVertical class="size-4 shrink-0" />
              </button>
            {/if}
          </div>
        {/each}
      </div>
    </div>
    <div class="border-t border-border bg-popover p-1.5">
      <button
        type="button"
        class="flex h-8 w-full items-center justify-center rounded-md px-2 text-label font-medium text-primary outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring"
        onclick={resetColumnPreferences}
      >
        Reset to default
      </button>
    </div>
  </DropdownMenu.Content>
{/snippet}

{#if iconOnly || label}
  <Tooltip.Provider delayDuration={300}>
    <DropdownMenu.Root bind:open={menuOpen}>
      <Tooltip.Root
        open={tooltipOpen && !menuOpen}
        onOpenChange={(next) => (tooltipOpen = next)}
        disableCloseOnTriggerClick
      >
        <Tooltip.Trigger>
          {#snippet child({ props: tooltipProps })}
            {@const tooltipHover = tooltipProps as TooltipHoverProps}
            <DropdownMenu.Trigger>
              {#snippet child({ props: menuProps })}
                {#if label}
                  <ToolbarChip
                    {...tooltipProps}
                    {...menuProps}
                    {label}
                    count={`${visibleColumnIds.length}/${columns.length}`}
                    priority="normal"
                    aria-label={`Columns: ${visibleColumnIds.length} of ${columns.length} shown`}
                    onpointerenter={(event) => {
                      tooltipHover.onpointerenter?.(event);
                      triggerEl = event.currentTarget as HTMLElement;
                      triggerHovered = true;
                    }}
                    onpointerleave={(event) => {
                      tooltipHover.onpointerleave?.(event);
                      triggerHovered = false;
                    }}
                  >
                    {#snippet icon()}
                      <Columns3 class="size-3.5" />
                    {/snippet}
                  </ToolbarChip>
                {:else}
                  <Button
                    {...tooltipProps}
                    {...menuProps}
                    variant={buttonVariant}
                    size={buttonSize}
                    class={buttonClass}
                    aria-label={`Columns: ${visibleColumnIds.length} of ${columns.length} shown`}
                    onpointerenter={(event) => {
                      tooltipHover.onpointerenter?.(event);
                      triggerEl = event.currentTarget as HTMLElement;
                      triggerHovered = true;
                    }}
                    onpointerleave={(event) => {
                      tooltipHover.onpointerleave?.(event);
                      triggerHovered = false;
                    }}
                  >
                    <Columns3 class="size-3.5" />
                  </Button>
                {/if}
              {/snippet}
            </DropdownMenu.Trigger>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="bottom" sideOffset={6} class="z-(--z-popover) text-caption">Columns</Tooltip.Content>
      </Tooltip.Root>
      {@render menuContent()}
    </DropdownMenu.Root>
  </Tooltip.Provider>
{:else}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <Button variant={buttonVariant} size={buttonSize} class={buttonClass} {...props}>
          <Columns3 class="size-3.5" />
          <span class={labelClass}>Columns</span>
          <Badge variant="secondary" class={badgeClass}>{visibleColumnIds.length}/{columns.length}</Badge>
        </Button>
      {/snippet}
    </DropdownMenu.Trigger>
    {@render menuContent()}
  </DropdownMenu.Root>
{/if}
