import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import MetricValueWidget from './MetricValueWidget.svelte';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
import type { WidgetDataCache } from '../dashboard-stream.svelte';

vi.mock('$app/navigation', () => ({ replaceState: vi.fn(), pushState: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: false }));

function makeWidget(metric: string): QueryWidgetDefinition {
  return {
    id: 'w1',
    title: 'KPI',
    kind: 'query',
    layout: { columnSpan: 3, rowSpan: 1 },
    config: {
      query: { view: 'spans', shape: 'single', metric },
      presentation: { display: 'metric' },
    },
  };
}

function renderWidget(
  metric: string,
  rows: Record<string, unknown>[],
  trend?: WidgetDataCache['trend'],
  range = '24h',
) {
  const dataCache: WidgetDataCache = { status: 'success', rows, trend };
  return render(MetricValueWidget, {
    props: { widget: makeWidget(metric), dataCache, range, onDrillDown: () => {} },
  }).body;
}

describe('MetricValueWidget', () => {
  it('reports a bad trend using the backend verdict', () => {
    const html = renderWidget('error_rate', [{ metric_value: 8 }], {
      currentValue: 8,
      priorValue: 7,
      direction: 'up',
      percentDelta: 12.3,
      absoluteDelta: 1,
      isGood: false,
    });
    expect(html).toContain('vs previous 24h');
  });

  it('treats the first nonzero value of a real prior window as New, not as growth', () => {
    const html = renderWidget('failed_conversations', [{ metric_value: 7 }], {
      currentValue: 7,
      priorValue: 0,
      direction: 'up',
      percentDelta: null,
      absoluteDelta: 7,
      isGood: false,
    });
    expect(html).toContain('New');
    expect(html).not.toContain('+7');
  });

  it('stays silent when the selected range has no comparable prior window', () => {
    const html = renderWidget('total_traces', [{ metric_value: 80 }], null, 'all');
    expect(html).not.toContain('No prior');
    expect(html).not.toContain('vs prior');
    expect(html).not.toContain('vs previous');
  });
});
