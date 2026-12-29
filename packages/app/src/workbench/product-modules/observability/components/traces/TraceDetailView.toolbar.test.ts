import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const COMPONENT_PATH = resolve(__dirname, 'TraceDetailView.svelte');
const TOOLBAR_PATH = resolve(__dirname, 'TraceViewToolbar.svelte');
const SPAN_TREE_PATH = resolve(__dirname, 'SpanTree.svelte');
const SPAN_DETAIL_PATH = resolve(__dirname, 'SpanDetail.svelte');

function source(path = COMPONENT_PATH): string {
  return readFileSync(path, 'utf8');
}

describe('TraceDetailView composition', () => {
  it('has view and onViewChange props', () => {
    const src = source();
    expect(src).toContain("view?: 'tree' | 'trajectory'");
    expect(src).toContain("onViewChange?: ((view: 'tree' | 'trajectory') => void) | null");
  });

  it('mounts exactly one toolbar, unconditionally, fed by controlled state/actions', () => {
    const src = source();
    const matches = src.match(/<TraceViewToolbar/g) ?? [];
    expect(matches.length).toBe(1);
    // No legacy density/header toggle survives in the view.
    expect(src).not.toContain('showHeader');
    expect(src).not.toContain('density=');
    expect(src).toContain('bind:searchQuery={treeSearchQuery}');
    expect(src).toContain('onToggleAll={toolbarToggleAll}');
    expect(src).toContain('onToggleMetrics={toolbarToggleMetrics}');
  });

  it('Trajectory button stays enabled for a lone trace (a single trace still has turns)', () => {
    expect(source(TOOLBAR_PATH)).not.toContain('disabled={!conversationId}');
    expect(source(TOOLBAR_PATH)).not.toContain('This trace has no conversation ID');
  });

  it('Escape exits search via keydowncapture in the view', () => {
    const src = source();
    expect(src).toContain('onkeydowncapture={handleTraceKeyboardShortcutCapture}');
    const capStart = src.indexOf('function handleTraceKeyboardShortcutCapture');
    const capEnd = src.indexOf('function ', capStart + 10);
    const capFn = src.slice(capStart, capEnd);
    expect(capFn).toContain('treeSearchActive');
    expect(capFn).toContain("event.key !== 'Escape'");
    expect(capFn).toContain('treeSearchActive = false');
  });

  it('"/" activates search and focuses input', () => {
    const src = source();
    const kbStart = src.indexOf('function handleTraceKeyboardShortcut(');
    const kbEnd = src.indexOf('function ', kbStart + 10);
    const kb = src.slice(kbStart, kbEnd);
    expect(kb).toContain('treeSearchActive = true');
    expect(kb).toContain('focusSearchInput()');
  });

  it('expand/collapse and metrics are unified actions dispatched by view', () => {
    const src = source();
    // Trajectory-side collapse still flows to the TrajectoryPane.
    expect(src).toContain('toggleAllTrajectorySteps');
    expect(src).toContain('toggleTrajectoryStep');
    expect(src).toContain('collapsedStepKeys={collapsedTrajectoryStepKeys}');
    expect(src).toContain('onToggleStep={toggleTrajectoryStep}');
    // A single pair of toolbar actions selects tree vs trajectory behavior.
    expect(src).toContain('function toolbarToggleAll()');
    expect(src).toContain('function toolbarToggleMetrics()');
    expect(src).toContain('if (isTrajectoryView) toggleAllTrajectorySteps();');
    expect(src).toContain('else toggleAllSpans();');
    expect(src).not.toContain('Expand / collapse is only available in Tree view');
  });

  it('keeps manual tree expand-all available for large forests and expands nested branches only', () => {
    const src = source();
    expect(src).toContain('? new Set(treeIndex.collapsibleKeys) : new Set()');
    expect(src).toContain('treeIndex.collapsibleKeys.size === 0');
    expect(src).not.toContain('canExpandAllSpans');
    expect(src).not.toContain('Expand all is disabled');
  });

  it('starts every trajectory subject fully expanded and preserves explicit collapses while paging', () => {
    const src = source();
    expect(src).toContain('const subjectKey = conversationId ?? effectiveTraceId;');
    expect(src).toContain('if (subjectKey !== initializedTrajectorySubjectKey)');
    expect(src).toContain('collapsedTrajectoryStepKeys = new Set();');
    expect(src).toContain('Content hydration remains viewport-gated in TrajectoryPane');
    expect(src).not.toContain('INITIAL_EXPANDED_TRAJECTORY_STEP_LIMIT');
    expect(src).not.toContain('trajectoryStepKeys.filter((key) => key !== selectedKey)');
  });

  it('J/K navigates adjacent trajectory steps', () => {
    const src = source();
    expect(src).toContain('if (isTrajectoryView) {');
    expect(src).toContain('onNextStep?.()');
    expect(src).toContain('onPrevStep?.()');
    expect(src).toContain('canNavigateNextStep');
    expect(src).toContain('canNavigatePrevStep');
    expect(src).not.toContain('onNextTrace');
    expect(src).not.toContain('onPreviousTrace');
  });

  it('TrajectoryPane is rendered in trajectory view', () => {
    const src = source();
    expect(src).toContain('<TrajectoryPane');
    expect(src).toContain('turns={trajectoryTurns}');
    expect(src).toContain('searchQuery={treeSearchQuery}');
    expect(src).toContain('onSelectSpan={handleTrajectorySpanSelect}');
    expect(src).toContain('selectedSpanTraceId={activeTrajectoryTraceId}');
    expect(src).not.toContain('traces={trajectoryTraces}');
    expect(src).not.toContain('anchorTraceId=');
    expect(src).not.toContain('onMessageClick=');
    expect(src).not.toContain('selectedTraceId=');
  });

  it('SpanTree is rendered inside the view === tree conditional and owns its scroll viewport', () => {
    const src = source();
    expect(src).toContain("{#if view === 'tree'}");
    const treeIf = src.indexOf("{#if view === 'tree'}");
    expect(src.indexOf('<SpanTree', treeIf)).toBeGreaterThan(treeIf);
    expect(source(SPAN_TREE_PATH)).toContain('<ScrollArea bind:viewportRef={treeViewportRef}');
  });

  it('conversationId prop exists and is used for forest identity / trajectory', () => {
    const src = source();
    expect(src).toContain('conversationId?: string | null');
    expect(src).toContain('conversationId = null,');
  });
});

describe('TraceViewToolbar presentation', () => {
  it('renders the Tree|Trajectory segmented control once, before the search-active branch', () => {
    const src = source(TOOLBAR_PATH);
    expect(src).toContain("import { Segmented } from '$lib/components/ui/segmented'");
    expect(src).toContain('<Segmented');
    expect(src).toContain('ariaLabel="Trace view"');
    expect(src).toContain("value: 'tree'");
    expect(src).toContain("label: 'Tree'");
    expect(src).toContain("value: 'trajectory'");
    expect(src).toContain("label: 'Trajectory'");
    expect(src).toContain('onViewChange?.(value)');
    // Trajectory is the first tab; Tree is secondary.
    expect(src.indexOf("value: 'trajectory'")).toBeLessThan(src.indexOf("value: 'tree'"));

    const toggleIdx = src.indexOf('<Segmented');
    const searchActiveIdx = src.indexOf('{#if searchActive}');
    expect(toggleIdx).toBeLessThan(searchActiveIdx);
  });

  it('is fully controlled: search query/active are bindable and toggle/metrics are callbacks', () => {
    const src = source(TOOLBAR_PATH);
    expect(src).toContain("searchQuery = $bindable('')");
    expect(src).toContain('searchActive = $bindable(false)');
    expect(src).toContain('onToggleAll');
    expect(src).toContain('onToggleMetrics');
  });

  it('has the two-state search: search icon, then back + autofocus input with clear', () => {
    const src = source(TOOLBAR_PATH);
    expect(src).toContain('placeholder="Search spans..."');
    expect(src).toContain('autofocus={true}');
    expect(src).toContain('data-trace-search-input');
    expect(src).toContain('Exit search');
    expect(src).toContain('Clear search');
    // Activating/leaving/clearing search only mutates controlled state.
    expect(src).toContain('searchActive = true');
    expect(src).toContain('searchActive = false');
    expect(src).toContain("searchQuery = ''");
  });

  it('exposes Tooltip+Kbd hints through the shared icon-button snippet', () => {
    const src = source(TOOLBAR_PATH);
    // Shortcuts are passed once into the shared icon-button snippet.
    expect(src).toContain("kbd: '/'");
    expect(src).toContain("kbd: 'C'");
    expect(src).toContain("kbd: 'M'");
    expect(src).toContain('<Kbd>{kbd}</Kbd>');
  });

  it('has no adjacent-trace navigation or page permalink', () => {
    const src = source(TOOLBAR_PATH);
    expect(src).not.toContain('onPreviousTrace');
    expect(src).not.toContain('Previous trace');
    expect(src).not.toContain('Next trace');
    expect(src).not.toContain('Open session page');
    expect(src).not.toContain('detailHref');
    // No density switch / outline permalink variant remains.
    expect(src).not.toContain('density');
    expect(src).not.toContain('Permalink</Button>');
  });
});

describe('close button ownership (SpanDetail)', () => {
  it('only one close button exists, inside the SpanDetail header', () => {
    const detail = source(SPAN_DETAIL_PATH);
    const closeMatches = detail.match(/aria-label="Close trace overview"/g);
    expect(closeMatches).not.toBeNull();
    expect(closeMatches!.length).toBe(1);
    const sectionsIdx = detail.indexOf('id="span-input-section"');
    const closeIdx = detail.indexOf('aria-label="Close trace overview"');
    expect(closeIdx).toBeGreaterThan(-1);
    expect(closeIdx).toBeLessThan(sectionsIdx);
  });

  it('close button only renders with onClose', () => {
    const detail = source(SPAN_DETAIL_PATH);
    expect(detail).toContain('{#if onClose}');
    expect(detail).not.toContain("presentation === 'drawer'");
  });

  it('the composition view keeps no duplicate close button in its toolbars', () => {
    const src = source();
    expect(src).not.toContain('Close trace overview');
  });
});

describe('host drawer contracts', () => {
  it('ResizableDetailDrawer has hideCloseButton prop', () => {
    const drawerSrc = readFileSync(
      resolve(__dirname, '../../../../../lib/components/shell/ResizableDetailDrawer.svelte'),
      'utf-8',
    );
    expect(drawerSrc).toContain('hideCloseButton = false');
    expect(drawerSrc).toContain('hideCloseButton?: boolean');
    expect(drawerSrc).toContain('onClose && !hideCloseButton');
  });

  it('TraceExplorerDrawer passes hideCloseButton={true} to the outer drawer', () => {
    const drawerSrc = source(resolve(__dirname, '../TraceExplorerDrawer.svelte'));
    expect(drawerSrc).toContain('hideCloseButton={true}');
  });
});
