<script lang="ts">
  import { browser } from '$app/environment';
import { afterNavigate, goto, replaceState } from '$app/navigation';
import { tick, untrack } from 'svelte';
import { toast } from 'svelte-sonner';
import Plus from '@lucide/svelte/icons/plus';
import { apiClient } from '$lib/api/browser-client';
import {
    createDashboard,
    deleteDashboard as deleteDashboardRequest,
    saveDashboard,
    setDefaultDashboard,
  } from '$lib/api/dashboard';
import type {
    DashboardSummary,
    WidgetDefinition,
    ProjectDashboard,
  } from '@provon/observability/dashboards/definition';
import { isQueryWidget } from '@provon/observability/dashboards/definition';
import { DEFAULT_SEARCH_WIDGET, DEFAULT_SYSTEM_TOPOLOGY_WIDGET } from '@provon/observability/dashboards/template';
import { defaultDashboardWidgetLayout } from '@provon/observability/dashboards/layout';
import { Button } from '$lib/components/ui/button';
import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import { syncDashboardUrl } from './dashboard-url-state';
import { configuredDashboardDefaultTimeRange } from './dashboard-default-time-range';
import { hasExplicitTimeRange } from '$lib/preferences/time-range-preference';
import DashboardToolbar from './DashboardToolbar.svelte';
import type { DashboardMode } from './dashboard-layout';
import WidgetEditor from './WidgetEditor.svelte';
import WidgetGrid from './WidgetGrid.svelte';
import {
    cloneWidget,
    haveSameWidgetDefinitions,
    serializeWidget,
    serializeWidgetQueries,
  } from './widget-config';
import {
    applyPageFiltersToWidgets,
    cloneDashboardPageFilters,
    normalizeDashboardRange,
    type DashboardPageFilters,
  } from './dashboard-filter-model';
import { widgetDrilldown } from './widget-navigation';
import { openTraceExplorerList } from '$lib/observability/trace-explorer.svelte';
import { createDashboardStream } from './dashboard-stream.svelte';
import { createDashboardSystemMap } from './dashboard-system-map.svelte';

  let {
    projectId,
    projectSlug,
    projectActivatedAt,
    initialRange,
    initialPageFilters,
    dashboard,
    dashboards,
    defaultDashboardId,
    canEdit = false,
  } = $props<{
    projectId: string;
    projectSlug: string;
    projectActivatedAt: number | null;
    initialRange: string;
    initialPageFilters: DashboardPageFilters;
    dashboard: ProjectDashboard;
    dashboards: DashboardSummary[];
    defaultDashboardId: string | null;
    canEdit?: boolean;
  }>();

  let range = $state<string>(configuredDashboardDefaultTimeRange());
  let pageFilters = $state(cloneDashboardPageFilters());
  // A range on the URL (deep link / shared link / back-forward) wins over the
  // remembered analysis window; it is evaluated once at mount.
  const urlHasExplicitRange =
    browser && hasExplicitTimeRange(new URLSearchParams(window.location.search), ['range']);
  let dashboardSeedKey = $state('');
  let currentDashboard = $state<ProjectDashboard | null>(null);
  let dashboardSummaries = $state<DashboardSummary[]>([]);
  let currentDefaultDashboardId = $state<string | null>(null);
  let widgets: WidgetDefinition[] = $state([]);
  let hasUnsavedChanges = $state(false);
  let isSavingDashboard = $state(false);
  let editingWidget: WidgetDefinition | null = $state(null);
  let showEditor = $state(false);
  let dashboardShellElement: HTMLElement | null = $state(null);
  let toolbarElement: HTMLElement | null = $state(null);
  let toolbarStuck = $state(false);
  let isDashboardFullscreen = $state(false);
  let fullscreenSupported = $state(false);
  let editorAppliedSignature = $state('');
  let dashboardDataReloadTimeout: ReturnType<typeof setTimeout> | null = null;
  let dashboardBottomSentinel: HTMLElement | null = $state(null);
  let hasRequestedDashboardData = false;

  const stream = createDashboardStream();
  const systemMap = createDashboardSystemMap();
  const hasSystemMapWidget = $derived(
    widgets.some((widget) => widget.kind === 'system-topology'),
  );
  const dashboardQueriesEnabled = $derived(projectActivatedAt !== null);
  const effectiveWidgets = $derived(applyPageFiltersToWidgets(widgets, pageFilters));
  const widgetQuerySignature = $derived(serializeWidgetQueries(effectiveWidgets));
  const activeDashboard = $derived(currentDashboard ?? dashboard);
  const activeDashboardSummaries = $derived(
    dashboardSummaries.length > 0 ? dashboardSummaries : dashboards,
  );
  $effect(() => {
    if (hasSystemMapWidget) void systemMap.load(projectId, range);
  });
  $effect(() => () => systemMap.dispose());
  const activeDefaultDashboardId = $derived(currentDefaultDashboardId ?? defaultDashboardId);
  const dashboardMode = $derived<DashboardMode>(
    isDashboardFullscreen ? 'fullscreen' : 'interactive',
  );

  function findScrollableParent(element: HTMLElement): HTMLElement | null {
    let node = element.parentElement;
    while (node) {
      const overflowY = getComputedStyle(node).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll') return node;
      node = node.parentElement;
    }
    return null;
  }

  // The toolbar divider exists only while the bar is pinned to the top of the
  // scroll pane after content has scrolled beneath it. At rest the chrome-row
  // band seats the bar on the pane's top edge and owns no divider.
  $effect(() => {
    if (!browser || dashboardMode !== 'interactive') {
      toolbarStuck = false;
      return;
    }
    const toolbar = toolbarElement;
    if (!toolbar) return;
    const scrollParent = findScrollableParent(toolbar);
    if (!scrollParent) return;

    let frame = 0;
    const update = () => {
      frame = 0;
      const stickyTop = Number.parseFloat(getComputedStyle(toolbar).top) || 0;
      const pinned =
        toolbar.getBoundingClientRect().top - scrollParent.getBoundingClientRect().top <=
        stickyTop + 0.5;
      // The chrome-row band already seats the toolbar on the scroll pane's top
      // edge at rest, so geometry alone would show the divider before any
      // scrolling. Only draw it once the pane has actually scrolled.
      toolbarStuck = pinned && scrollParent.scrollTop > 0.5;
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(update);
    };
    scrollParent.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    update();
    return () => {
      scrollParent.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  });

  let initializedFromProps = false;
  let navigationReady = $state(false);

  // Shallow routing requires SvelteKit's mounted root, including on a CSR-only
  // project's first load. Component effects can run before that root is ready.
  afterNavigate(() => {
    navigationReady = true;
  });

  $effect(() => {
    if (!projectId || !dashboard) return;
    currentDashboard = dashboard;
    dashboardSummaries = dashboards;
    currentDefaultDashboardId = defaultDashboardId;

    const nextSeedKey = `${projectId}:${dashboard.id}`;
    if (nextSeedKey === dashboardSeedKey) return;

    if (!initializedFromProps) {
      range = normalizeDashboardRange(initialRange);
      pageFilters = cloneDashboardPageFilters(initialPageFilters);
      initializedFromProps = true;
    }
    dashboardSeedKey = nextSeedKey;
    widgets = dashboard.definition.widgets.map(cloneWidget);
    hasUnsavedChanges = false;
    editingWidget = null;
    showEditor = false;
    editorAppliedSignature = '';
  });

  $effect(() => {
    const currentProjectId = projectId;
    const currentDashboardQueriesEnabled = dashboardQueriesEnabled;
    const currentRange = range;
    const currentWidgetQuerySignature = widgetQuerySignature;

    if (currentProjectId && currentRange && currentWidgetQuerySignature) {
      void currentDashboardQueriesEnabled;
      untrack(() => requestDashboardDataReload());
    }
    return () => {
      cancelDashboardDataReload();
      stream.close();
    };
  });

  $effect(() => {
    fullscreenSupported = Boolean(document.fullscreenEnabled);
    syncFullscreenState();
    document.addEventListener('fullscreenchange', syncFullscreenState);
    return () => document.removeEventListener('fullscreenchange', syncFullscreenState);
  });

  $effect(() => {
    syncDashboardUrl(navigationReady, range, pageFilters);
  });

  $effect(() => {
    if (!showEditor || !editingWidget) return;

    const nextSignature = serializeWidget(editingWidget);
    if (nextSignature === editorAppliedSignature) return;

    const nextWidget = cloneWidget(editingWidget);
    const existsIdx = widgets.findIndex((widget) => widget.id === nextWidget.id);
    widgets = existsIdx >= 0
      ? widgets.map((widget, index) => (index === existsIdx ? nextWidget : widget))
      : [...widgets, nextWidget];

    markDashboardChanged();
    editorAppliedSignature = nextSignature;
  });

  function markDashboardChanged() {
    hasUnsavedChanges = true;
  }

  function discardDashboardChanges() {
    if (isSavingDashboard) return;
    widgets = activeDashboard.definition.widgets.map(cloneWidget);
    closeWidgetEditor();
    hasUnsavedChanges = false;
  }

  function requestDashboardDataReload() {
    if (!hasRequestedDashboardData) {
      hasRequestedDashboardData = true;
      loadDashboardData();
      return;
    }
    scheduleDashboardDataReload();
  }

  function loadDashboardData(force = false) {
    stream.load(projectId, range, effectiveWidgets.filter(isQueryWidget), {
      enabled: dashboardQueriesEnabled,
      force,
    });
  }

  function refreshDashboardData() {
    loadDashboardData(true);
    if (hasSystemMapWidget) retrySystemMap();
  }

  function retrySystemMap() {
    void systemMap.load(projectId, range, true);
  }

  function scheduleDashboardDataReload() {
    if (dashboardDataReloadTimeout) clearTimeout(dashboardDataReloadTimeout);
    dashboardDataReloadTimeout = setTimeout(() => {
      dashboardDataReloadTimeout = null;
      loadDashboardData();
    }, 300);
  }

  function cancelDashboardDataReload() {
    if (!dashboardDataReloadTimeout) return;
    clearTimeout(dashboardDataReloadTimeout);
    dashboardDataReloadTimeout = null;
  }

  async function saveDashboardChanges() {
    if (!projectId || isSavingDashboard || !hasUnsavedChanges) return;

    isSavingDashboard = true;

    try {
      const savedDashboard = await saveDashboard(apiClient.withProject(projectId), activeDashboard.id, {
        definition: {
          widgets: widgets.map(cloneWidget),
        },
      });
      const savedWidgets = savedDashboard.definition.widgets.map(cloneWidget);
      currentDashboard = savedDashboard;
      syncDashboardSummary(savedDashboard);
      dashboardSeedKey = `${projectId}:${savedDashboard.id}`;
      if (!haveSameWidgetDefinitions(widgets, savedWidgets)) widgets = savedWidgets;
      hasUnsavedChanges = false;
      toast.success('Dashboard saved');
    } catch (err) {
      toast.error('Failed to save layout', {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      isSavingDashboard = false;
    }
  }

  async function selectDashboard(dashboardId: string) {
    if (dashboardId === activeDashboard.id) return;
    if (!confirmDiscardUnsavedChanges()) return;
    await goto(dashboardHref(dashboardId));
  }

  async function createNewDashboard(name: string): Promise<boolean> {
    if (!confirmDiscardUnsavedChanges()) return false;

    const dashboardName = name.trim() || nextDashboardName();

    try {
      const created = await createDashboard(apiClient.withProject(projectId), {
        name: dashboardName,
        definition: {
          widgets: [],
        },
      });
      hasUnsavedChanges = false;
      await goto(dashboardHref(created.id));
      return true;
    } catch (err) {
      toast.error('Failed to create dashboard', {
        description: err instanceof Error ? err.message : undefined,
      });
      return false;
    }
  }

  async function duplicateDashboardById(dashboardId: string) {
    const sourceSummary = activeDashboardSummaries.find(
      (summary: DashboardSummary) => summary.id === dashboardId,
    );
    const sourceName = dashboardId === activeDashboard.id
      ? activeDashboard.name
      : (sourceSummary?.name ?? 'Dashboard');

    try {
      const created = await createDashboard(
        apiClient.withProject(projectId),
        dashboardId === activeDashboard.id
          ? {
              name: `${sourceName} Copy`,
              definition: {
                widgets: widgets.map(cloneWidget),
              },
            }
          : {
              name: `${sourceName} Copy`,
              sourceDashboardId: dashboardId,
            },
      );
      hasUnsavedChanges = false;
      await goto(dashboardHref(created.id));
    } catch (err) {
      toast.error('Failed to duplicate dashboard', {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  async function renameDashboardById(dashboardId: string, name: string) {
    try {
      const saved = await saveDashboard(apiClient.withProject(projectId), dashboardId, {
        name: name.trim(),
      });
      if (dashboardId === activeDashboard.id) currentDashboard = saved;
      syncDashboardSummary(saved);
    } catch (err) {
      toast.error('Failed to rename dashboard', {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  async function deleteDashboardById(dashboardId: string) {
    if (activeDashboardSummaries.length <= 1) {
      toast.error('A project needs at least one dashboard.');
      return;
    }

    const dashboardName =
      activeDashboardSummaries.find((summary: DashboardSummary) => summary.id === dashboardId)?.name ??
      'this dashboard';
    if (!browser || !window.confirm(`Delete "${dashboardName}"?`)) return;

    try {
      const list = await deleteDashboardRequest(apiClient.withProject(projectId), dashboardId);
      dashboardSummaries = list.dashboards;
      currentDefaultDashboardId = list.defaultDashboardId;
      if (dashboardId === activeDashboard.id) {
        const nextDashboardId = list.defaultDashboardId ?? list.dashboards[0]?.id;
        if (nextDashboardId) {
          await goto(dashboardHref(nextDashboardId, list.defaultDashboardId));
        }
      }
    } catch (err) {
      toast.error('Failed to delete dashboard', {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  async function markDashboardDefaultById(dashboardId: string) {
    const activeDashboardId = activeDashboard.id;
    const wasDefaultPath = isDefaultDashboardPath();
    try {
      const list = await setDefaultDashboard(apiClient.withProject(projectId), dashboardId);
      dashboardSummaries = list.dashboards;
      currentDefaultDashboardId = list.defaultDashboardId;
      if (wasDefaultPath || dashboardId === activeDashboardId) {
        replaceState(dashboardHref(activeDashboardId, list.defaultDashboardId), {});
      }
    } catch (err) {
      toast.error('Failed to update default dashboard', {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  async function addNewWidget(kind: WidgetDefinition['kind'] = 'query') {
    if (!canEdit || isDashboardFullscreen) return;
    const widget: WidgetDefinition = kind === 'search'
      ? { ...cloneWidget(DEFAULT_SEARCH_WIDGET), id: `widget_${Date.now()}` }
      : kind === 'system-topology'
      ? { ...cloneWidget(DEFAULT_SYSTEM_TOPOLOGY_WIDGET), id: `widget_${Date.now()}` }
      : {
      id: `widget_${Date.now()}`,
      title: 'New chart',
      kind: 'query',
      layout: defaultDashboardWidgetLayout('metric'),
      config: { query: {
        view: 'spans',
        shape: 'single',
        metric: 'total_traces',
        filters: [],
      }, presentation: { display: 'metric' } },

    };
    widgets = [...widgets, cloneWidget(widget)];
    markDashboardChanged();
    await tick();
    startEditingWidget(widget);
    await scrollDashboardToBottom();
  }

  async function duplicateWidget(widget: WidgetDefinition) {
    if (!canEdit || isDashboardFullscreen) return;
    const copiedWidget = cloneWidget(widget);
    copiedWidget.id = `widget_${Date.now()}`;
    copiedWidget.title = `${widget.title} Copy`;
    widgets = [...widgets, copiedWidget];
    markDashboardChanged();
    await tick();
    startEditingWidget(copiedWidget);
    await scrollDashboardToBottom();
  }

  function deleteWidget(id: string) {
    if (!canEdit || isDashboardFullscreen) return;
    widgets = widgets.filter((widget) => widget.id !== id);
    stream.removeWidgetData(id);
    if (editingWidget?.id === id) closeWidgetEditor();
    markDashboardChanged();
  }

  function startEditingWidget(widget: WidgetDefinition) {
    if (!canEdit || isDashboardFullscreen) return;
    const editorWidget = cloneWidget(widget);
    editingWidget = editorWidget;
    editorAppliedSignature = serializeWidget(editorWidget);
    showEditor = true;
  }

  function closeWidgetEditor() {
    showEditor = false;
    editingWidget = null;
    editorAppliedSignature = '';
  }

  function reorderWidgets(nextWidgets: WidgetDefinition[]) {
    if (!canEdit || isDashboardFullscreen) return;
    widgets = nextWidgets.map(cloneWidget);
    markDashboardChanged();
  }

  function openWidgetDrilldown(widget: WidgetDefinition, row?: Record<string, unknown>) {
    if (!isQueryWidget(widget)) return;
    const target = widgetDrilldown({
      projectSlug,
      range,
      pageFilters,
      widget,
      row,
    });
    if (target.kind === 'href') {
      void goto(target.href);
      return;
    }
    openTraceExplorerList(projectId, target.filters);
  }

  function dashboardHref(
    dashboardId: string,
    defaultDashboardId = activeDefaultDashboardId,
  ): string {
    const query = browser ? window.location.search : '';
    if (dashboardId === defaultDashboardId) {
      return workspaceProjectRoutes.dashboard(projectSlug, { search: query });
    }
    return workspaceProjectRoutes.dashboardDetail(projectSlug, dashboardId, { search: query });
  }

  function isDefaultDashboardPath(): boolean {
    return browser && window.location.pathname === workspaceProjectRoutes.dashboard(projectSlug);
  }

  function confirmDiscardUnsavedChanges(): boolean {
    if (!hasUnsavedChanges) return true;
    return browser ? window.confirm('Discard unsaved dashboard changes?') : false;
  }

  function nextDashboardName(): string {
    const baseName = 'Untitled Dashboard';
    const existingNames = new Set(
      activeDashboardSummaries.map((summary: DashboardSummary) => summary.name.trim()),
    );
    if (!existingNames.has(baseName)) return baseName;

    let index = 2;
    while (existingNames.has(`${baseName} ${index}`)) index += 1;
    return `${baseName} ${index}`;
  }

  function syncDashboardSummary(nextDashboard: ProjectDashboard) {
    dashboardSummaries = dashboardSummaries.map((summary) =>
      summary.id === nextDashboard.id
        ? {
            ...summary,
            name: nextDashboard.name,
            description: nextDashboard.description,
            widgetCount: nextDashboard.definition.widgets.length,
            updatedAt: nextDashboard.updatedAt,
          }
        : summary,
    );
  }

  function syncFullscreenState() {
    isDashboardFullscreen = document.fullscreenElement === dashboardShellElement;
  }

  async function toggleDashboardFullscreen() {
    if (!browser || !fullscreenSupported || !dashboardShellElement) return;

    if (document.fullscreenElement === dashboardShellElement) {
      await document.exitFullscreen();
      return;
    }

    closeWidgetEditor();
    await dashboardShellElement.requestFullscreen();
  }

  async function scrollDashboardToBottom() {
    await tick();
    await nextAnimationFrame();
    await nextAnimationFrame();
    dashboardBottomSentinel?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }

  function nextAnimationFrame(): Promise<void> {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
</script>

<svelte:head>
  <title>{(currentDashboard ?? dashboard).name?.trim() || 'Dashboard'} · Provon</title>
</svelte:head>

<!--
  Native fullscreen promotes this shell to the top layer, so the ancestor
  PageStack gutter no longer applies. The fullscreen branch mirrors its
  responsive rhythm (24px / 32px sides, 16px / 24px top, 24px / 32px bottom);
  the top inset also clears the notch safe area on fullscreen displays.
-->
<div
  bind:this={dashboardShellElement}
  class="dashboard-fullscreen-shell w-full bg-background {dashboardMode === 'interactive'
    ? 'flex flex-col gap-2 overflow-visible'
    : 'flex h-svh min-h-0 flex-1 flex-col gap-2 overflow-hidden px-6 pt-[max(1rem,env(safe-area-inset-top))] pb-6 lg:px-8 lg:pt-[max(1.5rem,env(safe-area-inset-top))] lg:pb-8'}"
>
  {#if stream.streamStatus.active}
    <div class="fixed left-0 right-0 top-0 z-(--z-progress) h-1 animate-pulse bg-gradient-to-r from-success via-primary to-info transition-all duration-300"></div>
  {/if}

  <!--
    At rest the wrapper is exactly the chrome band: PageStack owns the top
    rhythm (the chrome-row band replaces the nav→toolbar inset) and the shell
    gap-2 owns the 8px toolbar→grid rhythm. When
    pinned, the bar sticks to the scroll pane's top edge and the absolutely
    positioned backdrop keeps the opaque surface and the band over the grid
    sliding beneath covered. The extension is out of flow and paints the same
    background, so at rest it is invisible and never changes the rhythm. The
    stuck hairline sits on the band's lower edge.
  -->
  <div
    bind:this={toolbarElement}
    class={dashboardMode === 'interactive' ? 'relative sticky top-0 z-40' : 'shrink-0'}
  >
    {#if dashboardMode === 'interactive'}
      <div
        class="pointer-events-none absolute inset-0 -z-10 bg-background"
        aria-hidden="true"
      ></div>
    {/if}
    <DashboardToolbar
      bind:range
      bind:pageFilters
      {projectId}
      {urlHasExplicitRange}
      dashboards={activeDashboardSummaries}
      activeDashboardId={activeDashboard.id}
      activeDashboardName={activeDashboard.name}
      defaultDashboardId={activeDefaultDashboardId}
      hasUnsavedChanges={hasUnsavedChanges}
      isSaving={isSavingDashboard}
      streamActive={stream.streamStatus.active}
      {canEdit}
      isFullscreen={isDashboardFullscreen}
      {fullscreenSupported}
      onSelectDashboard={selectDashboard}
      onCreateDashboard={createNewDashboard}
      onDuplicateDashboard={duplicateDashboardById}
      onRenameDashboard={renameDashboardById}
      onDeleteDashboard={deleteDashboardById}
      onSetDefaultDashboard={markDashboardDefaultById}
      onSave={saveDashboardChanges}
      onDiscardChanges={discardDashboardChanges}
      onAddWidget={addNewWidget}
      onRefresh={refreshDashboardData}
      onToggleFullscreen={toggleDashboardFullscreen}
    />
    {#if dashboardMode === 'interactive' && toolbarStuck}
      <!-- Full-bleed rule: 100vw centred on the page column and clipped by the
           shell's overflow-x-hidden scroll pane, so it spans the pane edges. -->
      <span
        class="pointer-events-none absolute bottom-0 left-1/2 z-10 h-px w-screen -translate-x-1/2 bg-border/70"
        aria-hidden="true"
      ></span>
    {/if}
  </div>

  <div class="flex min-w-0 {dashboardMode === 'interactive' ? '' : 'min-h-0 flex-1 overflow-hidden'}">
    <div class="min-w-0 flex-1 {dashboardMode === 'interactive' ? '' : 'min-h-0 overflow-y-auto overscroll-contain'}">
      {#if widgets.length === 0 && !showEditor}
        {#snippet emptyDashboardActions()}
          <div class="flex items-center justify-center gap-3">
            {#if canEdit && dashboardMode === 'interactive'}
              <Button
                size="sm"
                onclick={() => void addNewWidget()}
                class="h-8 gap-1.5 px-4 text-label font-medium"
              >
                <Plus class="size-3.5" /> Add widget
              </Button>
            {/if}
            <a
              href={workspaceProjectRoutes.home(projectSlug)}
              class="text-label text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
            >
              New task
            </a>
          </div>
        {/snippet}
        <EmptyState
          title="This dashboard is empty"
          description="Add widgets to track sessions, failures, findings, guardrail matches, cost, and usage."
          class="{dashboardMode === 'interactive' ? 'min-h-80' : 'h-full'} border-none p-px"
          actions={emptyDashboardActions}
        />
      {:else}
        <div class="p-px">
          <WidgetGrid
            systemMapState={systemMap.state}
            onRetrySystemMap={retrySystemMap}
            {widgets}
            {projectSlug}
            widgetData={stream.widgetData}
            {range}
            mode={dashboardMode}
            {canEdit}
            editingWidgetId={editingWidget?.id ?? null}
            bind:bottomSentinel={dashboardBottomSentinel}
            onEdit={startEditingWidget}
            onDuplicate={duplicateWidget}
            onDelete={deleteWidget}
            onReorder={reorderWidgets}
            onDrillDown={openWidgetDrilldown}
            {projectId}
          />
        </div>
      {/if}
    </div>

    {#if dashboardMode === 'interactive' && showEditor && editingWidget}
      <WidgetEditor bind:widget={editingWidget} onClose={closeWidgetEditor} />
    {/if}
  </div>
</div>
