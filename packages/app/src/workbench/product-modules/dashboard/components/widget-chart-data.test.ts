import { describe, expect, it } from 'vitest';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
import { setWidgetMetric, setWidgetDisplay } from './widget-config';
import {
  createBreakdownModel,
  createTimeSeriesModel,
  timeSeriesValueDomain,
} from './widget-chart-data';

describe('dashboard chart data', () => {
  it('aligns additional metrics by time in configured order even when buckets are missing', () => {
    const widget = timeseriesWidget();
    widget.config.query = {
      view: 'spans',
      shape: 'timeseries',
      metric: 'model_input_tokens',
      additionalMetrics: ['model_output_tokens'],
    };
    const model = createTimeSeriesModel(widget, [
      { time_key: 2, metric_key: 'model_output_tokens', metric_value: 10 },
      { time_key: 1, metric_key: 'model_input_tokens', metric_value: 40 },
    ]);
    expect(model.points).toEqual([
      { time_key: 1, series_0: 40, series_1: 0 },
      { time_key: 2, series_0: 0, series_1: 10 },
    ]);
  });
  it('uses raw peaks for overlap, summed peaks for stacked, and proportions for normalized', () => {
    const model = createTimeSeriesModel(timeseriesWidget(), [
      { time_key: 1, group_key: 'OK', metric_value: 60 },
      { time_key: 1, group_key: 'ERROR', metric_value: 15 },
      { time_key: 2, group_key: 'OK', metric_value: 50 },
      { time_key: 2, group_key: 'ERROR', metric_value: 20 },
    ]);
    expect(timeSeriesValueDomain(model.points, model.series, 'overlap')).toEqual([0, 60]);
    expect(timeSeriesValueDomain(model.points, model.series, 'stacked')).toEqual([0, 75]);
    expect(timeSeriesValueDomain(model.points, model.series, 'normalized')).toEqual([0, 1]);
  });
  it('keeps domains finite for empty, zero, and invalid values', () => {
    const model = createTimeSeriesModel(timeseriesWidget(), [
      { time_key: 1, group_key: 'OK', metric_value: 'invalid' },
      { time_key: 1, group_key: 'ERROR', metric_value: 0 },
    ]);
    expect(timeSeriesValueDomain([], [])).toEqual([0, 1]);
    expect(timeSeriesValueDomain(model.points, model.series, 'stacked')).toEqual([0, 1]);
  });
  it('preserves negative extents instead of clipping signed metric values', () => {
    const model = createTimeSeriesModel(timeseriesWidget(), [
      { time_key: 1, group_key: 'a', metric_value: -2 },
      { time_key: 1, group_key: 'b', metric_value: -3 },
      { time_key: 2, group_key: 'a', metric_value: 4 },
      { time_key: 2, group_key: 'b', metric_value: 6 },
    ]);
    expect(timeSeriesValueDomain(model.points, model.series, 'overlap')).toEqual([-3, 6]);
    expect(timeSeriesValueDomain(model.points, model.series, 'stacked')).toEqual([-5, 10]);
  });

  it('keeps colliding dimension labels in separate time series', () => {
    const widget = timeseriesWidget();
    const model = createTimeSeriesModel(widget, [
      { time_key: 1, group_key: 'a-b', metric_value: 2 },
      { time_key: 1, group_key: 'a/b', metric_value: 3 },
    ]);

    expect(model.series.map((series) => series.key)).toEqual(['series_0', 'series_1']);
    expect(model.series.map((series) => series.label)).toEqual(['a-b', 'a/b']);
    expect(model.points[0]).toMatchObject({
      time_key: 1,
      series_0: 2,
      series_1: 3,
    });
  });

  it('computes category shares and preserves semantic status colors', () => {
    const model = createBreakdownModel([
      { group_key: 'OK', metric_value: 90 },
      { group_key: 'ERROR', metric_value: 10 },
    ]);

    expect(model.total).toBe(100);
    expect(model.points.map((point) => point.percent)).toEqual([90, 10]);
    expect(model.points[0]?.color).toBe('var(--color-success)');
    expect(model.points[1]?.color).toBe('var(--color-destructive)');
  });
});

describe('dashboard display editing', () => {
  it('updates query shape and defaults when changing display', () => {
    const widget = timeseriesWidget();

    setWidgetDisplay(widget, 'donut');

    expect(widget.config.query).toMatchObject({
      shape: 'breakdown',
      dimensions: ['status'],
    });
    expect(widget.config.query.timeBucket).toBeUndefined();
    expect(widget.config.presentation).toEqual({ display: 'donut' });
  });

  it('falls back from additive-only visualizations when the metric changes', () => {
    const widget = timeseriesWidget();
    setWidgetDisplay(widget, 'area');

    setWidgetMetric(widget, 'p95_latency');

    expect(widget.config.presentation.display).toBe('line');
    expect(widget.config.query.shape).toBe('timeseries');
  });
});

function timeseriesWidget(): QueryWidgetDefinition {
  return {
    id: 'trace-volume',
    title: 'Trace Volume',
    kind: 'query',
    layout: { columnSpan: 6, rowSpan: 2 },
    config: {
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'total_traces',
        dimensions: ['status'],
        timeBucket: 'day',
      },
      presentation: {
        display: 'line',
      },
    },
  };
}
