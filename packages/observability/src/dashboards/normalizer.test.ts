import { describe, expect, it } from 'vitest';
import { maxDashboardWidgets, widgetDisplays } from './constants.js';
import { widgetQueryShapeByDisplay } from './options.js';
import { normalizeDashboardDefinition } from './normalizer.js';

describe('dashboard definition normalizer', () => {
  it.each(widgetDisplays)('normalizes the %s display without retired fields', (display) => {
    const shape = widgetQueryShapeByDisplay[display];
    const widget = {
      kind: 'query',
      id: 'w',
      title: 'Requests',
      layout: { columnSpan: 6, rowSpan: 2 },
      config: {
        query: {
          view: 'spans',
          shape,
          metric: 'total_traces',
          ...(shape === 'breakdown' || display === 'distribution_trend'
            ? { dimensions: ['status'] }
            : {}),
        },
        presentation: {
          display,
          ...(display === 'radial' ? { goal: { target: 100, label: 'Requests' } } : {}),
        },
      },
    };
    const normalized = normalizeDashboardDefinition({ widgets: [widget] });
    const result = normalized.widgets[0]!;
    expect(result.config.presentation.display).toBe(display);
    expect(result.config).not.toHaveProperty('visual');
    expect(result.config.presentation).not.toHaveProperty('kind');
    expect(normalizeDashboardDefinition(normalized)).toEqual(normalized);
  });

  it('rejects retired and unknown presentation fields instead of converting them', () => {
    const base = {
      kind: 'query',
      id: 'w',
      title: 'Requests',
      layout: { columnSpan: 6, rowSpan: 2 },
    };
    const query = { view: 'spans', shape: 'single', metric: 'total_traces' };
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [{ ...base, config: { query, visual: { kind: 'metric' } } }],
      }),
    ).toThrow('does not accept visual');
    for (const presentation of [
      { kind: 'metric' },
      { display: 'metric', kind: 'metric' },
      { display: 'metric', color: 'red' },
    ]) {
      expect(() =>
        normalizeDashboardDefinition({ widgets: [{ ...base, config: { query, presentation } }] }),
      ).toThrow('does not accept');
    }
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [{ ...base, config: { query, presentation: { display: 'unknown' } } }],
      }),
    ).toThrow('display is invalid');
  });

  it('requires a positive radial goal and rejects goals on other displays', () => {
    const base = {
      kind: 'query',
      id: 'w',
      title: 'Requests',
      layout: { columnSpan: 6, rowSpan: 2 },
    };
    const query = { view: 'spans', shape: 'single', metric: 'total_traces' };
    for (const goal of [undefined, { target: 0 }, { target: -1 }]) {
      expect(() =>
        normalizeDashboardDefinition({
          widgets: [{ ...base, config: { query, presentation: { display: 'radial', goal } } }],
        }),
      ).toThrow(/goal/);
    }
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [
          {
            ...base,
            config: { query, presentation: { display: 'metric', goal: { target: 100 } } },
          },
        ],
      }),
    ).toThrow('goals are only supported by radial');
  });

  it.each(['area', 'bar'] as const)(
    'defaults %s series layout and validates its scope',
    (display) => {
      const base = {
        kind: 'query',
        id: 'w',
        title: 'Requests',
        layout: { columnSpan: 6, rowSpan: 2 },
      };
      const query = { view: 'spans', shape: 'timeseries', metric: 'total_traces' };
      for (const dimensions of [undefined, ['status']]) {
        const result = normalizeDashboardDefinition({
          widgets: [
            { ...base, config: { query: { ...query, dimensions }, presentation: { display } } },
          ],
        }).widgets[0]!;
        if (result.kind !== 'query') throw new Error('Expected query widget');
        expect(result.config.presentation.seriesLayout).toBe(dimensions ? 'stacked' : 'overlap');
      }
      for (const seriesLayout of ['overlap', 'stacked', 'normalized']) {
        expect(() =>
          normalizeDashboardDefinition({
            widgets: [
              {
                ...base,
                config: {
                  query: { ...query, dimensions: ['status'] },
                  presentation: { display, seriesLayout },
                },
              },
            ],
          }),
        ).not.toThrow();
        expect(() =>
          normalizeDashboardDefinition({
            widgets: [
              { ...base, config: { query, presentation: { display: 'line', seriesLayout } } },
            ],
          }),
        ).toThrow('series layouts are only supported');
      }
    },
  );

  it.each(['search', 'system-topology', 'agent-spend', 'hourly-usage'])(
    'rejects retired kind %s',
    (kind) => {
      expect(() =>
        normalizeDashboardDefinition({
          widgets: [
            {
              kind,
              id: 'w',
              title: 'Widget',
              layout: { columnSpan: 12, rowSpan: 2 },
              config: {},
            },
          ],
        }),
      ).toThrow('kind is invalid');
    },
  );

  it.each([
    [{ additionalMetrics: ['total_spans'], dimensions: ['service'] }, 'ungrouped time series'],
    [{ additionalMetrics: ['total_traces'] }, 'metrics must be distinct'],
    [{ additionalMetrics: ['total_cost'] }, 'incompatible additional metric'],
    [{ autoTimeBucket: true, timeBucket: 'day' }, 'without a fixed bucket'],
  ])('rejects incompatible time series settings: %j', (settings, message) => {
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [
          {
            kind: 'query',
            id: 'w',
            title: 'Traces',
            layout: { columnSpan: 12, rowSpan: 2 },
            config: {
              query: { view: 'spans', shape: 'timeseries', metric: 'total_traces', ...settings },
              presentation: { display: 'bar', seriesLayout: 'stacked' },
            },
          },
        ],
      }),
    ).toThrow(message);
  });
  it('rejects retired top-level fields and mismatched config shapes', () => {
    const base = { id: 'test', title: 'Test', layout: { columnSpan: 12, rowSpan: 1 } };
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [{ ...base, kind: 'query', config: { defaultMode: 'auto' } }],
      }),
    ).toThrow('does not accept defaultMode');
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [{ ...base, kind: 'search', search: { defaultMode: 'auto' } }],
      }),
    ).toThrow('does not accept search');
    expect(() =>
      normalizeDashboardDefinition({ widgets: [{ ...base, kind: 'search', config: null }] }),
    ).toThrow('config must be an object');
  });
  it('normalizes widget presentation icon URLs', () => {
    const definition = normalizeDashboardDefinition({
      widgets: [
        {
          id: 'agent-cost',
          title: 'Claude Code Cost',
          kind: 'query',
          layout: { columnSpan: 2, rowSpan: 1 },
          config: {
            query: { view: 'spans', shape: 'single', metric: 'total_cost' },
            presentation: {
              display: 'metric',
              icon: { url: ' https://example.com/icons/claude.svg ' },
            },
          },
        },
      ],
    });

    expect(definition.widgets[0]?.config.presentation).toEqual({
      display: 'metric',
      icon: { url: 'https://example.com/icons/claude.svg' },
    });
    expect(definition.widgets[0]?.layout).toEqual({
      columnSpan: 2,
      rowSpan: 1,
    });
  });

  it('enforces the dashboard widget limit', () => {
    const widget = {
      title: 'Total traces',
      kind: 'query',
      layout: { columnSpan: 3, rowSpan: 1 },
      config: {
        query: { view: 'spans', shape: 'single', metric: 'total_traces' },
        presentation: { display: 'metric' },
      },
    };

    expect(() =>
      normalizeDashboardDefinition({
        widgets: Array.from({ length: maxDashboardWidgets + 1 }, (_, index) => ({
          ...widget,
          id: `widget-${index}`,
        })),
      }),
    ).toThrow(`Dashboard cannot contain more than ${maxDashboardWidgets} widgets`);
  });

  it('rejects unsafe widget presentation icon URLs', () => {
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [
          {
            id: 'agent-cost',
            title: 'Claude Code Cost',
            kind: 'query',
            layout: { columnSpan: 2, rowSpan: 1 },
            config: {
              query: { view: 'spans', shape: 'single', metric: 'total_cost' },
              presentation: {
                display: 'metric',
                icon: { url: 'javascript:alert(1)' },
              },
            },
          },
        ],
      }),
    ).toThrow('icon URL must be an HTTP(S) or root-relative URL');
  });

  it('rejects unsupported widget layout sizes', () => {
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [
          {
            id: 'agent-cost',
            title: 'Claude Code Cost',
            kind: 'query',
            layout: { columnSpan: 7, rowSpan: 1 },
            config: {
              query: { view: 'spans', shape: 'single', metric: 'total_cost' },
              presentation: { display: 'metric' },
            },
          },
        ],
      }),
    ).toThrow('layout column span is invalid');
  });

  it('rejects visualizations that do not match the query shape', () => {
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [
          {
            id: 'latency-trend',
            title: 'Latency Trend',
            kind: 'query',
            layout: { columnSpan: 6, rowSpan: 2 },
            config: {
              query: {
                view: 'spans',
                shape: 'single',
                metric: 'p95_latency',
              },
              presentation: { display: 'line' },
            },
          },
        ],
      }),
    ).toThrow('display line requires timeseries query data');
  });

  it('rejects a summed summary of non-additive metrics', () => {
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [
          {
            id: 'w',
            title: 'Latency summary',
            kind: 'query',
            layout: { columnSpan: 3, rowSpan: 1 },
            config: {
              query: {
                view: 'spans',
                shape: 'breakdown',
                metric: 'p95_latency',
                dimensions: ['model'],
              },
              presentation: { display: 'summary' },
            },
          },
        ],
      }),
    ).toThrow('requires an additive metric');
  });

  it('allows arbitrary ranked lists and two-thirds footprints', () => {
    const result = normalizeDashboardDefinition({
      widgets: [
        {
          id: 'w',
          title: 'Model latency',
          kind: 'query',
          layout: { columnSpan: 8, rowSpan: 2 },
          config: {
            query: {
              view: 'spans',
              shape: 'breakdown',
              metric: 'p95_latency',
              dimensions: ['model'],
            },
            presentation: { display: 'list' },
          },
        },
      ],
    });
    expect(result.widgets[0]?.config.presentation.display).toBe('list');
    expect(result.widgets[0]?.config.query.metric).toBe('p95_latency');
  });

  it('rejects part-to-whole charts for non-additive metrics', () => {
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [
          {
            id: 'latency-share',
            title: 'Latency Share',
            kind: 'query',
            layout: { columnSpan: 4, rowSpan: 2 },
            config: {
              query: {
                view: 'spans',
                shape: 'breakdown',
                metric: 'p95_latency',
                dimensions: ['status'],
              },
              presentation: { display: 'donut' },
            },
          },
        ],
      }),
    ).toThrow('display donut requires an additive metric');
  });

  it('allows medium-cardinality donut dimensions with a small explicit limit', () => {
    const result = normalizeDashboardDefinition({
      widgets: [
        {
          id: 'tool-calls',
          title: 'Tool calls',
          kind: 'query',
          layout: { columnSpan: 6, rowSpan: 2 },
          config: {
            query: {
              view: 'spans',
              shape: 'breakdown',
              metric: 'tool_span_count',
              dimensions: ['tool'],
              limit: 6,
            },
            presentation: { display: 'donut' },
          },
        },
      ],
    });
    expect(result.widgets[0]?.config.presentation.display).toBe('donut');
  });

  it('rejects medium-cardinality donut dimensions without a small limit', () => {
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [
          {
            id: 'tool-calls',
            title: 'Tool calls',
            kind: 'query',
            layout: { columnSpan: 6, rowSpan: 2 },
            config: {
              query: {
                view: 'spans',
                shape: 'breakdown',
                metric: 'tool_span_count',
                dimensions: ['tool'],
              },
              presentation: { display: 'donut' },
            },
          },
        ],
      }),
    ).toThrow('explicit limit of 6 or fewer');
  });

  it('rejects high-cardinality donut dimensions', () => {
    expect(() =>
      normalizeDashboardDefinition({
        widgets: [
          {
            id: 'trace-share',
            title: 'Trace share',
            kind: 'query',
            layout: { columnSpan: 6, rowSpan: 2 },
            config: {
              query: {
                view: 'spans',
                shape: 'breakdown',
                metric: 'tool_span_count',
                dimensions: ['trace_name'],
                limit: 6,
              },
              presentation: { display: 'donut' },
            },
          },
        ],
      }),
    ).toThrow('do not support high-cardinality dimensions');
  });
});
