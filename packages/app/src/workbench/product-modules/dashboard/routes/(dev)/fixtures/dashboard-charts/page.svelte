<script lang="ts">
  import { untrack } from 'svelte';
  import type { WidgetDefinition } from '@provon/observability/dashboards/definition';
  import { normalizeDashboardDefinition } from '@provon/observability/dashboards/normalizer';
  import { Button } from '$lib/components/ui/button';
  import WidgetGrid from '../../../../components/WidgetGrid.svelte';
  import WidgetEditor from '../../../../components/WidgetEditor.svelte';
  import { cloneWidget, serializeWidget } from '../../../../components/widget-config';
  import { DEFAULT_SEARCH_WIDGET, DEFAULT_SYSTEM_TOPOLOGY_WIDGET } from '@provon/observability/dashboards/template';
  import type { DashboardSystemMapState } from '../../../../components/dashboard-system-map.svelte';
  import type { DashboardMode } from '../../../../components/dashboard-layout';
  import { chartFixtureDisplays, chartFixtureRows, chartFixtureWidget } from '../../../../__fixtures__/charts';

  let widgets = $state<WidgetDefinition[]>([]);
  let editingWidget = $state<WidgetDefinition | null>(null);
  let bottomSentinel = $state<HTMLElement | null>(null);
  let lastAction = $state('No action');
  let validation = $state('Configuration valid');
  let systemMapState = $state<DashboardSystemMapState>({ status: 'loading' });
  let narrow = $state(false);
  let fixtureElement = $state<HTMLElement | null>(null);
  let mode = $state<DashboardMode>('interactive');
  function readySystemMap() {
    systemMapState = { status: 'ready', refreshing: false, data: {
      topology: {
        gatewayEnabled: true, guardrailMode: 'audit', autoRouterEnabled: true,
        modelPolicyCount: 2, configuredProviderCount: 3, readyProviderCount: 2, traceCaptureMode: 'filtered',
      },
      pulse: { totalTraces: 1200, errorTraces: 12, guardrailTraces: 3 },
    } };
  }
  const widgetData = $derived(Object.fromEntries(widgets.map((widget) => [widget.id, {
    status: 'success' as const,
    rows: widget.kind === 'query' ? chartFixtureRows(widget) : [],
  }])));

  function reset() {
    widgets = [cloneWidget(DEFAULT_SYSTEM_TOPOLOGY_WIDGET), cloneWidget(DEFAULT_SEARCH_WIDGET), ...chartFixtureDisplays.map(chartFixtureWidget)];
    readySystemMap();
    editingWidget = null;
    validation = 'Configuration valid';
    lastAction = 'No action';
  }
  $effect(() => { reset(); });
  $effect(() => {
    if (!editingWidget) return;
    const signature = serializeWidget(editingWidget);
    const id = editingWidget.id;
    untrack(() => {
      widgets = widgets.map((widget) => widget.id === id ? JSON.parse(signature) as WidgetDefinition : widget);
    });
  });

  function validateConfiguration() {
    try {
      widgets = normalizeDashboardDefinition({ widgets }).widgets;
      validation = 'Configuration valid';
    } catch (error) {
      validation = error instanceof Error ? error.message : 'Invalid configuration';
    }
  }
</script>

<svelte:head><title>Dashboard charts validation · Provon</title></svelte:head>
<svelte:document onfullscreenchange={() => { mode = document.fullscreenElement === fixtureElement ? 'fullscreen' : 'interactive'; }} />
{#if import.meta.env.DEV}
  <main bind:this={fixtureElement} class="mx-auto max-w-6xl space-y-4 overflow-auto bg-background p-6 {mode === 'fullscreen' ? 'h-screen w-screen max-w-none' : ''}">
    <h1 class="text-title font-semibold">Dashboard client chart validation</h1>
    <p class="text-label text-muted-foreground">Development only · Sample data · No database writes or telemetry requests.</p>
    <div class="flex flex-wrap items-center gap-3">
      <Button onclick={reset}>Reset sample</Button>
      <Button variant="outline" onclick={validateConfiguration}>Validate configuration</Button>
      <Button variant="outline" onclick={() => { narrow = !narrow; }}>Narrow preview</Button>
      <Button variant="outline" onclick={() => { systemMapState = { status: 'error', error: 'System map unavailable' }; }}>System map error</Button>
      <Button variant="outline" onclick={() => { void (mode === 'fullscreen' ? document.exitFullscreen() : fixtureElement?.requestFullscreen()); }}>{mode === 'fullscreen' ? 'Exit fullscreen' : 'Fullscreen'}</Button>
      <span role="status" class="text-label">{validation}</span>
    </div>
    <p class="text-caption text-muted-foreground">Last action: {lastAction}</p>
    <div class={narrow ? 'w-[390px] max-w-full' : ''}>
    <WidgetGrid
      {widgets} projectSlug="sample" {widgetData} range="1d" {mode} canEdit={true}
      systemMapState={systemMapState} onRetrySystemMap={readySystemMap}
      editingWidgetId={editingWidget?.id ?? null} bind:bottomSentinel
      onEdit={(widget) => { editingWidget = cloneWidget(widget); }}
      onReorder={(next) => { widgets = next; }}
      onDuplicate={(widget) => { widgets = [...widgets, { ...cloneWidget(widget), id: `${widget.id}-copy-${widgets.length}` }]; }}
      onDelete={(id) => { widgets = widgets.filter((widget) => widget.id !== id); if (editingWidget?.id === id) editingWidget = null; }}
      onDrillDown={(widget, row) => { lastAction = `${widget.title}: ${String(row?.group_key ?? 'all')}`; }}
    />
    </div>
    {#if editingWidget}
      <WidgetEditor bind:widget={editingWidget} onClose={() => { editingWidget = null; }} />
    {/if}
  </main>
{/if}
