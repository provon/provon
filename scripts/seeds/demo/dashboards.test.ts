import { isQueryWidget } from '@provon/observability/dashboards/definition';
import { normalizeDashboardDefinition } from '@provon/observability/dashboards/normalizer';
import { SPANS_OBSERVABILITY_VIEW } from '@provon/observability/views/spans';
import { describe, expect, it } from 'vitest';
import { AI_AGENTS_COST_DASHBOARD } from './dashboards.js';

describe('AI_AGENTS_COST_DASHBOARD', () => {
  it('normalizes cleanly and every widget queries a real spans-view metric', () => {
    // normalizeDashboardDefinition throws on unknown metric/dimension/filter.
    const normalized = normalizeDashboardDefinition(AI_AGENTS_COST_DASHBOARD);
    expect(normalized.widgets.length).toBe(
      AI_AGENTS_COST_DASHBOARD.widgets.filter(isQueryWidget).length,
    );

    const metrics = new Set(Object.keys(SPANS_OBSERVABILITY_VIEW.metrics));
    const dimensions = new Set(Object.keys(SPANS_OBSERVABILITY_VIEW.dimensions));
    const filterColumns = new Set(Object.keys(SPANS_OBSERVABILITY_VIEW.filterColumns));

    for (const widget of normalized.widgets.filter(isQueryWidget)) {
      expect(metrics.has(widget.config.query.metric)).toBe(true);
      for (const dimension of widget.config.query.dimensions ?? []) {
        expect(dimensions.has(dimension), `${widget.id} dimension ${dimension}`).toBe(true);
      }
      for (const filter of widget.config.query.filters ?? []) {
        expect(filterColumns.has(filter.column), `${widget.id} filter ${filter.column}`).toBe(true);
      }
    }
  });

  it('anchors every widget to the engineering environment seeded by telemetry', () => {
    for (const widget of AI_AGENTS_COST_DASHBOARD.widgets.filter(isQueryWidget)) {
      const hasEnvironmentFilter = (widget.config.query.filters ?? []).some(
        (filter) => filter.column === 'environment' && filter.value === 'engineering',
      );
      expect(hasEnvironmentFilter, widget.id).toBe(true);
    }
  });

  it('covers KPI, per-agent cost, breakdown, and time-series views', () => {
    const shapes = new Set(
      AI_AGENTS_COST_DASHBOARD.widgets
        .filter(isQueryWidget)
        .map((widget) => widget.config.query.shape),
    );
    expect(shapes).toEqual(new Set(['single', 'breakdown', 'timeseries']));
  });
});
