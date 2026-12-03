import { describe, expect, it } from 'vitest';
import { breakdownTotal, createBreakdownItems } from './breakdown-model';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';

const widget: QueryWidgetDefinition = {
  id: 'w',
  title: 'Cost',
  kind: 'query',
  layout: { columnSpan: 3, rowSpan: 1 },
  config: {
    query: { view: 'spans', shape: 'breakdown', metric: 'total_cost', dimensions: ['model'] },
    presentation: { display: 'summary' },
  },
};

describe('breakdown-model', () => {
  it('projects arbitrary model cost rows with currency values', () => {
    const items = createBreakdownItems(widget, [
      { group_key: 'model-a', metric_value: 1.25 },
      { group_key: 'model-b', metric_value: 2 },
    ]);
    expect(items.map((i) => i.label)).toEqual(['model-a', 'model-b']);
    expect(items[0]?.formattedValue).toBe('$1.25');
    expect(breakdownTotal(items)).toBe(3.25);
  });
  it('supports raw dimension fields and preserves source rows for drilldown', () => {
    const w = {
      ...widget,
      config: {
        ...widget.config,
        query: {
          ...widget.config.query,
          dimensions: ['severity'],
          view: 'findings' as const,
          metric: 'open_findings',
        },
      },
    };
    const row = { severity: 'critical', metric_value: 2 };
    const items = createBreakdownItems(w, [row]);
    expect(items[0]).toMatchObject({ label: 'Critical', tone: 'danger', value: 2 });
    expect(items[0]?.source).toBe(row);
  });
  it('never totals missing or nonfinite values as zero', () => {
    const items = createBreakdownItems(widget, [
      { group_key: 'missing', metric_value: null },
      { group_key: 'invalid', metric_value: 'NaN' },
    ]);
    expect(items.map((i) => i.formattedValue)).toEqual(['—', '—']);
    expect(breakdownTotal(items)).toBeNull();
  });
  it('enriches finding rows without changing the input query or row order', () => {
    const w = {
      ...widget,
      config: {
        ...widget.config,
        query: {
          view: 'findings' as const,
          shape: 'breakdown' as const,
          metric: 'open_findings',
          dimensions: ['finding'],
        },
      },
    };
    expect(
      createBreakdownItems(w, [
        {
          finding: 'f',
          title: 'Timeout',
          severity: 'high',
          category_label: 'Reliability',
          metric_value: 4,
        },
      ])[0],
    ).toMatchObject({
      label: 'Timeout',
      metaLabel: 'High',
      valueLabel: '4 sessions',
    });
  });
});
