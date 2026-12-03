import { describe, expect, it } from 'vitest';
import { DEFAULT_DASHBOARD_WIDGETS, DEFAULT_DASHBOARD } from './template.js';
import { isQueryWidget } from './definition.js';
import { normalizeDashboardDefinition } from './normalizer.js';

const queryWidgets = DEFAULT_DASHBOARD_WIDGETS.filter(isQueryWidget);
describe('default dashboard template', () => {
  it('normalizes topology, attention cards, mixed attention widgets, and trends', () => {
    expect(normalizeDashboardDefinition(DEFAULT_DASHBOARD).widgets).toHaveLength(9);
    expect(DEFAULT_DASHBOARD_WIDGETS.map((w) => w.id)).toEqual([
      'system-topology',
      'open-findings',
      'failed-sessions-kpi',
      'sessions',
      'cost',
      'failing-agents',
      'tool-calls',
      'traffic-failures',
      'p95-latency',
    ]);
  });
  it('keeps four compact summary cards in a complete first row', () => {
    for (const w of queryWidgets.slice(0, 4)) {
      expect(w.layout).toEqual({ columnSpan: 3, rowSpan: 1 });
    }
    expect(queryWidgets[0]?.config.presentation.display).toBe('summary');
  });
  it('pairs agent ranking with tool-call share in one attention row', () => {
    const attention = queryWidgets.slice(4, 6);
    expect(attention.map((w) => w.config.presentation.display)).toEqual([
      'horizontal_bar',
      'donut',
    ]);
    expect(attention.map((w) => w.layout)).toEqual([
      { columnSpan: 6, rowSpan: 2 },
      { columnSpan: 6, rowSpan: 2 },
    ]);
    expect(attention[0]?.config.query.dimensions).toEqual(['agent']);
    expect(attention[1]?.config.query).toMatchObject({
      metric: 'tool_span_count',
      dimensions: ['tool'],
      limit: 6,
    });
  });
  it('keeps latency distinct from the trace volume axis', () => {
    const trends = queryWidgets.slice(6);
    expect(trends[0]?.config.query).toMatchObject({
      metric: 'total_traces',
      dimensions: ['status'],
    });
    expect(trends[1]?.config.query).toMatchObject({ metric: 'p95_latency', shape: 'timeseries' });
    expect(trends[1]?.title).toBe('P95 latency');
  });
  it('does not seed a search widget into the default overview', () => {
    expect(DEFAULT_DASHBOARD_WIDGETS.some((w) => w.kind === 'search')).toBe(false);
  });
  it('removes detailed spend analysis from Overview', () => {
    expect(
      DEFAULT_DASHBOARD_WIDGETS.some((w) => ['cost-trend', 'model-spend'].includes(w.id)),
    ).toBe(false);
  });
  it('tiles complete rows without dense placement or reordering', () => {
    expect(queryWidgets.slice(0, 4).reduce((sum, w) => sum + w.layout.columnSpan, 0)).toBe(12);
    for (const row of [queryWidgets.slice(4, 6), queryWidgets.slice(6)]) {
      expect(row.reduce((sum, w) => sum + w.layout.columnSpan, 0)).toBe(12);
      expect(new Set(row.map((w) => w.layout.rowSpan)).size).toBe(1);
    }
  });
});
