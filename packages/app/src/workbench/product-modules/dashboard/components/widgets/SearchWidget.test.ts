import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SEARCH_WIDGET } from '@provon/observability/dashboards/template';
import SearchWidget from './SearchWidget.svelte';
import WidgetGrid from '../WidgetGrid.svelte';
import SearchWidgetEditor from '../SearchWidgetEditor.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn(), pushState: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: false }));
vi.mock('$workbench/host', () => ({ workbenchHostCapabilities: { mcp: true } }));

describe('SearchWidget rendering', () => {
  it('renders search immediately without loading query data or claiming autofocus', () => {
    const html = render(WidgetGrid, {
      props: {
        widgets: [DEFAULT_SEARCH_WIDGET],
        projectSlug: 'demo',
        widgetData: {},
        systemMapState: { status: 'loading' },
        onRetrySystemMap: vi.fn(),
        range: '7d',
        mode: 'interactive',
        canEdit: false,
        editingWidgetId: null,
        bottomSentinel: null,
        onDrillDown: vi.fn(),
      },
    }).body;
    expect(html).toContain('role="search"');
    expect(html).toContain('Search scope: Auto');
    expect(html).not.toContain('animate-pulse');
    expect(html).not.toContain('autofocus');
    expect(html).not.toContain('Configure Search');
    expect(html).not.toContain('Open Sessions');
  });
  it('uses the configured mode and keeps the transient query empty', () => {
    const html = render(SearchWidget, {
      props: {
        projectId: 'project-1',
        widget: { ...DEFAULT_SEARCH_WIDGET, config: { defaultMode: 'user-id' } },
      },
    }).body;
    expect(html).toContain('Search scope: User ID');
    expect(html).toContain('Search user IDs...');
    expect(html).toContain('value=""');
  });
  it('renders only search configuration without chart controls', () => {
    const html = render(SearchWidgetEditor, {
      props: { widget: DEFAULT_SEARCH_WIDGET },
    }).body;
    expect(html).toContain('Default search mode');
    expect(html).toContain('Width');
    expect(html).not.toContain('Data Query');
    expect(html).not.toContain('Display as');
  });
});
