<script lang="ts">
  import type { Component } from 'svelte';
  import type { LucideProps } from '@lucide/svelte';
  import Activity from '@lucide/svelte/icons/activity';
import AlertTriangle from '@lucide/svelte/icons/alert-triangle';
import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
import CircleX from '@lucide/svelte/icons/circle-x';
import Clock from '@lucide/svelte/icons/clock';
import Coins from '@lucide/svelte/icons/coins';
import Copy from '@lucide/svelte/icons/copy';
import ExternalLink from '@lucide/svelte/icons/external-link';
import Filter from '@lucide/svelte/icons/filter';
import GripVertical from '@lucide/svelte/icons/grip-vertical';
import MessagesSquare from '@lucide/svelte/icons/messages-square';
import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
import Settings from '@lucide/svelte/icons/settings';
import ShieldAlert from '@lucide/svelte/icons/shield-alert';
import Trash from '@lucide/svelte/icons/trash';
import TrendingUp from '@lucide/svelte/icons/trending-up';
import Users from '@lucide/svelte/icons/users';
import { Badge } from '$lib/components/ui/badge/index.js';
import { Button } from '$lib/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '$lib/components/ui/card/index.js';
import { widgetContentPresentation } from './widget-content-presentation';
import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
import type { WidgetDefinition } from '@provon/observability/dashboards/definition';
import {
    dashboardWidgetBlockSize,
    mediumDashboardWidgetColumnSpan,
    type DashboardMode,
  } from './dashboard-layout';
import type { WidgetDataCache } from './dashboard-stream.svelte';
import WidgetRenderer from './WidgetRenderer.svelte';
import SearchWidget from './widgets/SearchWidget.svelte';
import SystemTopologyWidget from './widgets/SystemTopologyWidget.svelte';
import Waypoints from '@lucide/svelte/icons/waypoints';
import type { DashboardSystemMapState } from './dashboard-system-map.svelte';
import Search from '@lucide/svelte/icons/search';
import { widgetHeaderPresentation } from './widget-header';
import {
    formatDimensionLabel,
    formatMetricLabel,
    haveSameWidgetOrder,
    widgetDimension,
  } from './widget-config';

  let {
    widgets,
    projectId = '',
    projectSlug,
    widgetData,
    systemMapState,
    onRetrySystemMap,
    range,
    mode,
    canEdit,
    editingWidgetId,
    bottomSentinel = $bindable(null),
    onEdit,
    onDuplicate,
    onDelete,
    onReorder,
    onDrillDown,
  } = $props<{
    widgets: WidgetDefinition[];
    projectId?: string;
    projectSlug: string;
    widgetData: Record<string, WidgetDataCache>;
    systemMapState: DashboardSystemMapState;
    onRetrySystemMap: () => void;
    range: string;
    mode: DashboardMode;
    canEdit: boolean;
    editingWidgetId: string | null;
    bottomSentinel: HTMLElement | null;
    onEdit?: (widget: WidgetDefinition) => void;
    onDuplicate?: (widget: WidgetDefinition) => void;
    onDelete?: (id: string) => void;
    onReorder?: (widgets: WidgetDefinition[]) => void;
    onDrillDown: (widget: WidgetDefinition, row?: Record<string, unknown>) => void;
  }>();

  // One glyph per widget identity: distinct metrics must not collapse onto the
  // same generic icon, or the header stops telling cards apart.
  function widgetGlyph(widget: WidgetDefinition): Component<LucideProps> {
    if (widget.kind === 'search') return Search;
    if (widget.kind === 'system-topology') return Waypoints;
    const metric = widget.kind === 'query' ? widget.config.query.metric : '';
    if (metric === 'total_traces') return TrendingUp;
    if (metric === 'open_findings') return ShieldAlert;
    if (metric === 'failed_conversations') return CircleX;
    if (metric === 'total_conversations') return MessagesSquare;
    if (metric === 'total_spans' || metric === 'llm_span_count' || metric === 'tool_span_count') return Activity;
    if (metric.includes('latency')) return Clock;
    if (metric.includes('error')) return AlertTriangle;
    if (metric === 'unique_users') return Users;
    if (metric === 'total_cost') return Coins;
    return Activity;
  }

  let draggingWidgetId: string | null = $state(null);
  let dragOverWidgetId: string | null = $state(null);
  let dragIntent: 'before' | 'after' | null = $state(null);
  let dragInsertIndex: number | null = $state(null);

  const displayedWidgets = $derived(getPreviewWidgets());
  const editingEnabled = $derived(canEdit && mode === 'interactive');

  function resetWidgetDragState() {
    draggingWidgetId = null;
    dragOverWidgetId = null;
    dragIntent = null;
    dragInsertIndex = null;
  }

  function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
  }

  function setWidgetDropTarget(nextWidgetId: string | null, nextIntent: 'before' | 'after' | null, nextInsertIndex: number | null) {
    if (dragOverWidgetId === nextWidgetId && dragIntent === nextIntent && dragInsertIndex === nextInsertIndex) return;
    dragOverWidgetId = nextWidgetId;
    dragIntent = nextIntent;
    dragInsertIndex = nextInsertIndex;
  }

  function getPreviewWidgets(): WidgetDefinition[] {
    if (!draggingWidgetId || dragInsertIndex === null) return widgets;
    const dragged = widgets.find((widget: WidgetDefinition) => widget.id === draggingWidgetId);
    if (!dragged) return widgets;
    const rest = widgets.filter((widget: WidgetDefinition) => widget.id !== draggingWidgetId);
    const preview = [...rest];
    preview.splice(clamp(dragInsertIndex, 0, rest.length), 0, dragged);
    return preview;
  }

  function commitWidgetDrag() {
    if (!draggingWidgetId || dragInsertIndex === null) return;
    const nextWidgets = getPreviewWidgets();
    if (!haveSameWidgetOrder(widgets, nextWidgets)) onReorder?.(nextWidgets);
  }

  function getDragIntent(event: DragEvent, target: HTMLElement): 'before' | 'after' {
    const rect = target.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const horizontalDistance = Math.abs(event.clientX - centerX) / Math.max(rect.width, 1);
    const verticalDistance = Math.abs(event.clientY - centerY) / Math.max(rect.height, 1);
    if (horizontalDistance > verticalDistance) return event.clientX > centerX ? 'after' : 'before';
    return event.clientY > centerY ? 'after' : 'before';
  }

  function onWidgetDragStart(event: DragEvent, widgetId: string) {
    if (!editingEnabled) {
      event.preventDefault();
      return;
    }
    const sourceIndex = widgets.findIndex((widget: WidgetDefinition) => widget.id === widgetId);
    if (sourceIndex < 0) {
      event.preventDefault();
      return;
    }
    draggingWidgetId = widgetId;
    dragOverWidgetId = null;
    dragIntent = null;
    dragInsertIndex = sourceIndex;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', widgetId);
      const handle = event.currentTarget;
      const card = handle instanceof HTMLElement ? handle.closest<HTMLElement>('[data-widget-card]') : null;
      if (card) event.dataTransfer.setDragImage(card, 24, 24);
    }
  }

  function onWidgetGridDragOver(event: DragEvent) {
    if (!editingEnabled || !draggingWidgetId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const target = event.target;
    const widgetElement = target instanceof Element ? target.closest<HTMLElement>('[data-widget-id]') : null;
    if (widgetElement?.dataset.widgetId) {
      updateWidgetDropTarget(event, widgetElement.dataset.widgetId, widgetElement);
      return;
    }
    setWidgetDropTarget(null, 'after', widgets.filter((widget: WidgetDefinition) => widget.id !== draggingWidgetId).length);
  }

  function updateWidgetDropTarget(event: DragEvent, targetWidgetId: string, targetElement: HTMLElement) {
    if (!draggingWidgetId || targetWidgetId === draggingWidgetId) return;
    const rest = widgets.filter((widget: WidgetDefinition) => widget.id !== draggingWidgetId);
    const targetIndex = rest.findIndex((widget: WidgetDefinition) => widget.id === targetWidgetId);
    if (targetIndex < 0) return;
    const intent = getDragIntent(event, targetElement);
    setWidgetDropTarget(targetWidgetId, intent, targetIndex + (intent === 'after' ? 1 : 0));
  }

  function onWidgetDrop(event: DragEvent) {
    if (!editingEnabled) return;
    event.preventDefault();
    commitWidgetDrag();
    resetWidgetDragState();
  }

  function onWidgetHandleKeydown(event: KeyboardEvent, widgetId: string) {
    if (!editingEnabled) return;
    const index = widgets.findIndex((widget: WidgetDefinition) => widget.id === widgetId);
    if (index < 0) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      if (index > 0) onReorder?.(moveWidget(widgets, index, index - 1));
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      if (index < widgets.length - 1) onReorder?.(moveWidget(widgets, index, index + 1));
    }
  }

  function moveWidget(source: WidgetDefinition[], fromIndex: number, toIndex: number): WidgetDefinition[] {
    const reordered = [...source];
    const [moved] = reordered.splice(fromIndex, 1);
    if (!moved) return source;
    reordered.splice(toIndex, 0, moved);
    return reordered;
  }

</script>

<div
  class="dashboard-grid relative"
  role="list"
  data-mode={mode}
  ondragover={onWidgetGridDragOver}
  ondrop={onWidgetDrop}
>
  {#each displayedWidgets as widget (widget.id)}
    {@const dataCache = widgetData[widget.id] || { status: 'loading', rows: [] }}
    {@const metric = widget.kind === 'query' ? widget.config.query.metric : ''}
    {@const dimension = widget.kind === 'query' ? widgetDimension(widget) : undefined}
    {@const display = widget.kind === 'query' ? widget.config.presentation.display : widget.kind}
    {@const iconUrl = widget.kind === 'query' ? widget.config.presentation.icon?.url : undefined}
    {@const Glyph = widgetGlyph(widget)}
    {@const blockSize = dashboardWidgetBlockSize(widget.layout.rowSpan)}
    {@const header = widgetHeaderPresentation(widget, editingWidgetId === widget.id)}
    <div
      class="dashboard-grid-item relative min-w-0 hover:z-10 focus-within:z-10 {draggingWidgetId ? 'transition-none' : 'transition-colors duration-200'} {draggingWidgetId === widget.id ? 'opacity-70 ring-1 ring-primary/20' : ''} {editingWidgetId === widget.id ? 'rounded-lg ring-1 ring-primary/40 ring-offset-2 ring-offset-background' : ''} {dragOverWidgetId === widget.id && draggingWidgetId !== widget.id ? 'rounded-lg ring-1 ring-primary/25 ring-offset-2 ring-offset-background' : ''}"
      style={`--dashboard-widget-span:${widget.layout.columnSpan};--dashboard-widget-medium-span:${mediumDashboardWidgetColumnSpan(widget.layout.columnSpan)};--dashboard-widget-row-span:${widget.layout.rowSpan}`}
      data-widget-id={widget.id}
      data-widget-column-span={widget.layout.columnSpan}
      data-widget-row-span={widget.layout.rowSpan}
      data-drop-intent={dragOverWidgetId === widget.id ? dragIntent : undefined}
      role="listitem"
    >
      <Card
        class="group/card relative flex h-full flex-col gap-0 rounded-lg border-border bg-card py-0 shadow-none {widgetContentPresentation(display).cardOverflow}"
        style={`height:${blockSize}`}
        data-widget-card=""
      >
        <CardHeader class="relative z-30 flex h-12 shrink-0 items-center bg-transparent px-5 py-0 !pb-0">
          <div class="flex min-w-0 items-center gap-2">
            {#if editingEnabled}
              <button
                type="button"
                class="flex size-7 shrink-0 cursor-grab items-center justify-center rounded-md bg-muted p-1.5 text-foreground transition-colors active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 group-hover/card:bg-muted/80"
                draggable={true}
                ondragstart={(event) => onWidgetDragStart(event, widget.id)}
                ondragend={resetWidgetDragState}
                onkeydown={(event) => onWidgetHandleKeydown(event, widget.id)}
                title="Drag to reorder widget. Use arrow keys to move."
                aria-label="Drag to reorder widget. Use arrow keys to move."
              >
                <span class="flex group-hover/card:hidden group-focus-within/card:hidden">
                  {#if iconUrl}
                    <img src={iconUrl} alt="" class="size-4 rounded-sm object-contain" loading="lazy" referrerpolicy="no-referrer" />
                  {:else}
                    <Glyph class="size-4" />
                  {/if}
                </span>
                <span class="hidden group-hover/card:flex group-focus-within/card:flex"><GripVertical class="size-3.5" /></span>
              </button>
            {:else}
              <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground" aria-hidden="true">
                {#if iconUrl}
                  <img src={iconUrl} alt="" class="size-4 rounded-sm object-contain" loading="lazy" referrerpolicy="no-referrer" />
                {:else}
                  <Glyph class="size-4" />
                {/if}
              </span>
            {/if}

            <div class="flex min-w-0 flex-1 items-baseline gap-2">
              <CardTitle class="flex min-w-0 items-baseline gap-1.5 text-body font-medium leading-none text-foreground">
                <span class="truncate" title={widget.title}>{widget.title}</span>
                {#if header.showFilteredBadge}
                  <Badge
                    variant="outline"
                    class="flex h-4 shrink-0 items-center gap-0.5 border-primary/20 bg-primary/10 px-1 text-micro font-medium text-primary shadow-none"
                    title="Widget filters active"
                  >
                    <Filter class="size-2.5" />
                    <span class={widget.layout.columnSpan <= 3 ? 'sr-only' : ''}>Filtered</span>
                  </Badge>
                {/if}
              </CardTitle>
              {#if header.showQueryDescription}
                <CardDescription class="hidden min-w-0 truncate text-caption font-medium leading-none text-muted-foreground sm:block">
                  {formatMetricLabel(metric)} {dimension ? `by ${formatDimensionLabel(dimension)}` : ''}
                </CardDescription>
              {/if}
            </div>
          </div>

          <div class="dashboard-widget-actions absolute right-3 top-1/2 z-20 flex -translate-y-1/2 items-center gap-1 opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100 {editingEnabled ? 'rounded-md bg-background/95 p-1' : ''}">
            {#if widget.kind === 'query'}
              <Button
                variant="ghost"
                size="icon"
                class="size-7 rounded-full text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                onclick={() => onDrillDown(widget)}
                title={`View all ${widget.title}`}
                aria-label={`View all ${widget.title}`}
              >
                <ArrowUpRight class="size-3.5" />
              </Button>
            {/if}
            {#if editingEnabled}
              <Button
                variant="ghost"
                size="icon"
                class="size-7 rounded-full text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                onclick={() => onEdit?.(widget)}
                title="Configure widget"
                aria-label={`Configure ${widget.title}`}
              >
                <Settings class="size-3.5" />
              </Button>

              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  {#snippet child({ props: triggerProps })}
                    <Button {...triggerProps} variant="ghost" size="icon" class="size-7 rounded-full text-muted-foreground hover:bg-sidebar-accent hover:text-foreground" title="Widget actions"><MoreHorizontal class="size-4" /></Button>
                  {/snippet}
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end" class="w-40 rounded-md border-border">
                  <DropdownMenu.Group>
                    {#if widget.kind === 'query' && widget.config.query.view === 'spans'}
                      <DropdownMenu.Item onclick={() => onDrillDown(widget)} class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label"><ExternalLink class="size-3.5 text-muted-foreground" /><span>Open Sessions</span></DropdownMenu.Item>
                    {/if}
                    <DropdownMenu.Item onclick={() => onDuplicate?.(widget)} class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label"><Copy class="size-3.5 text-muted-foreground" /><span>Duplicate</span></DropdownMenu.Item>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item variant="destructive" onclick={() => onDelete?.(widget.id)} class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label text-destructive hover:bg-accent hover:text-destructive focus:bg-accent! focus:text-destructive! focus:**:text-destructive!"><Trash class="size-3.5" /><span>Delete</span></DropdownMenu.Item>
                  </DropdownMenu.Group>
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            {/if}
          </div>
        </CardHeader>

        <CardContent class="relative flex min-h-0 flex-1 flex-col {widgetContentPresentation(display).contentClass}">
          {#if widget.kind === 'search'}
            <SearchWidget {projectId} {widget} />
          {:else if widget.kind === 'system-topology'}
            <SystemTopologyWidget {projectId} {projectSlug} state={systemMapState} onRetry={onRetrySystemMap} />
          {:else}
            <WidgetRenderer {widget} {dataCache} {range} {mode} onDrillDown={(row) => onDrillDown(widget, row)} />
          {/if}
        </CardContent>
      </Card>
    </div>
  {/each}

  <div bind:this={bottomSentinel} class="pointer-events-none absolute bottom-0 left-0 h-px w-px" aria-hidden="true"></div>
</div>

<style>
  .dashboard-grid {
    display: grid;
    grid-template-columns: repeat(12, minmax(0, 1fr));
    grid-auto-rows: 8rem;
    grid-auto-flow: row;
    gap: 1rem;
    container-type: inline-size;
  }

  .dashboard-grid-item {
    grid-column: span 12;
    grid-row: span var(--dashboard-widget-row-span);
  }

  @container (min-width: 40rem) {
    .dashboard-grid-item {
      grid-column: span var(--dashboard-widget-medium-span);
    }
  }

  @container (min-width: 56rem) {
    .dashboard-grid-item {
      grid-column: span var(--dashboard-widget-span);
    }
  }

  @media (hover: none) {
    .dashboard-widget-actions {
      opacity: 1;
    }
  }
</style>
