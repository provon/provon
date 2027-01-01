import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  QueryWidgetDefinition,
  WidgetDisplay,
  WidgetQueryShape,
} from '@provon/observability/dashboards/definition';
import type { WidgetDataCache } from './dashboard-stream.svelte';
import WidgetRenderer from './WidgetRenderer.svelte';
import QueryWidgetEditor from './QueryWidgetEditor.svelte';
import TimeSeriesWidget from './widgets/TimeSeriesWidget.svelte';

vi.mock('$app/navigation', () => ({ replaceState: vi.fn(), pushState: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: false }));

function makeWidget(
  rowSpan: QueryWidgetDefinition['layout']['rowSpan'],
  options: {
    display?: WidgetDisplay;
    shape?: WidgetQueryShape;
    metric?: string;
    view?: 'spans';
    dimensions?: string[];
  } = {},
): QueryWidgetDefinition {
  return {
    id: 'empty-metric',
    title: 'Failed Sessions',
    kind: 'query',
    layout: { columnSpan: 6, rowSpan },
    config: {
      query: {
        view: options.view ?? 'spans',
        shape: options.shape ?? 'single',
        metric: options.metric ?? 'total_traces',
        ...(options.dimensions ? { dimensions: options.dimensions } : {}),
      },
      presentation: { display: options.display ?? 'metric' },
    },
  };
}

function renderState(
  rowSpan: QueryWidgetDefinition['layout']['rowSpan'],
  dataCache: WidgetDataCache,
  options: Parameters<typeof makeWidget>[1] = {},
) {
  const widget = makeWidget(rowSpan, options);
  return render(WidgetRenderer, {
    props: { widget, dataCache, range: '1d', mode: 'interactive', onDrillDown: () => {} },
  }).body;
}

describe('WidgetRenderer', () => {
  it('renders the chart navigator only when enabled and there is a range to inspect', () => {
    const widget = makeWidget(2, { display: 'bar', shape: 'timeseries', metric: 'total_cost' });
    const rows = [
      { time_key: Date.UTC(2027, 0, 1), metric_value: 0 },
      { time_key: Date.UTC(2027, 0, 2), metric_value: 10 },
    ];
    const plot = (rangeNavigator: boolean, data = rows) =>
      render(TimeSeriesWidget, { props: { widget, rows: data, rangeNavigator, utc: true } }).body;

    expect(plot(true)).toContain('Start of visible chart range');
    expect(plot(true)).toContain('End of visible chart range');
    expect(plot(false)).not.toContain('data-chart-range-navigator');
    expect(plot(true, rows.slice(1))).not.toContain('data-chart-range-navigator');
  });

  it.each(['radial', 'bar', 'metric'] as const)(
    'edits %s presentation with only its relevant controls',
    (display) => {
      const widget: QueryWidgetDefinition = {
        kind: 'query',
        id: 'w',
        title: 'Requests',
        layout: { columnSpan: 6, rowSpan: 2 },
        config: {
          query: {
            view: 'spans',
            shape: display === 'bar' ? 'timeseries' : 'single',
            metric: 'total_traces',
          },
          presentation: { display, ...(display === 'radial' ? { goal: { target: 200 } } : {}) },
        },
      };
      const html = render(QueryWidgetEditor, {
        props: { widget },
      }).body;
      expect(html).toContain('Display as');
      if (display === 'radial') {
        expect(html).toContain('Goal target');
        expect(html).toContain('value="200"');
      } else expect(html).not.toContain('Goal target');
      if (display === 'bar') expect(html).toContain('Series layout');
      else expect(html).not.toContain('Series layout');
    },
  );

  it.each([1, 2, 3] as const)(
    'renders zero for %i-row metric cards instead of an empty state',
    (rowSpan) => {
      const html = renderState(rowSpan, { status: 'success', rows: [] });
      expect(html).toContain('>0<');
      expect(html).not.toContain('No matching data');
    },
  );

  it('renders zero for a summary card with no breakdown rows', () => {
    const html = renderState(
      1,
      { status: 'success', rows: [] },
      {
        display: 'summary',
        shape: 'breakdown',
        view: 'spans',
        metric: 'total_traces',
        dimensions: ['status'],
      },
    );
    expect(html).toContain('>0<');
    expect(html).not.toContain('No matching data');
  });

  it.each([1, 2, 3] as const)(
    'uses the same concise empty-state copy for %i-row dimension widgets',
    (rowSpan) => {
      const html = renderState(
        rowSpan,
        { status: 'success', rows: [] },
        { display: 'bar', shape: 'timeseries' },
      );
      expect(html).toContain('No matching data');
      expect(html).toContain('Adjust the range or filters.');
      expect(html).not.toContain('<svg');
      expect(html).not.toContain('No dashboard data found');
    },
  );

  it.each([1, 2, 3] as const)(
    'uses plain-language errors without rendering long technical details in %i-row cards',
    (rowSpan) => {
      const error = 'The requested dashboard query could not be completed. '.repeat(8);
      const html = renderState(rowSpan, { status: 'error', rows: [], error });
      expect(html).toContain("Couldn't load data");
      expect(html).toContain('Refresh to try again.');
      expect(html).toContain(`title="${error}"`);
      expect(html.replace(`title="${error}"`, '')).not.toContain(error);
      expect(html).not.toContain('Query Failed');
      expect(html).not.toContain('<svg');
    },
  );
});
