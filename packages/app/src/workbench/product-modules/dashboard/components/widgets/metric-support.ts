import type { DashboardWidgetTrend } from '@provon/observability/dashboards/definition';
import { isAllTimeRangeValue, isCustomTimeRange } from '@provon/observability/time-range';
import { formatValue } from '../widget-config';

/** Counts where any nonzero value is inherently undesirable. */
const FAILURE_COUNT_METRICS = ['error_count', 'failed_conversations'] as const;

export type MetricSupportTone = 'good' | 'bad' | 'neutral';

export type MetricSupportState =
  | { kind: 'none' }
  | { kind: 'steady'; context: string }
  | { kind: 'new'; tone: MetricSupportTone }
  | {
      kind: 'trend';
      direction: 'up' | 'down';
      value: string;
      tone: MetricSupportTone;
      context: string;
    };

export function isFailureCountMetric(metric: string): boolean {
  return (FAILURE_COUNT_METRICS as readonly string[]).includes(metric);
}

/**
 * The prior window is the same span immediately before the selected range.
 * "All time" has no comparable window; a custom interval is labeled generically.
 */
export function comparisonContext(range: string | null | undefined): string | null {
  const value = range?.trim().toLowerCase();
  if (!value || isAllTimeRangeValue(value)) return null;
  if (isCustomTimeRange(value)) return 'vs previous period';
  return `vs previous ${value}`;
}

/**
 * A KPI only speaks about a comparison when one exists. Missing baselines stay
 * silent instead of rendering a "No prior" status; a real prior window with
 * zero activity becomes "New" rather than a fabricated +N growth.
 */
export function metricSupportState(
  trend: DashboardWidgetTrend | null | undefined,
  metric: string,
  range: string | null | undefined,
): MetricSupportState {
  const context = comparisonContext(range);
  if (!context || !trend) return { kind: 'none' };
  if (trend.currentValue === 0 && trend.priorValue === 0) return { kind: 'none' };
  if (trend.priorValue === 0) {
    return { kind: 'new', tone: isFailureCountMetric(metric) ? 'bad' : 'neutral' };
  }
  if (trend.direction === 'flat') return { kind: 'steady', context };

  const sign = trend.direction === 'up' ? '+' : '';
  const value =
    trend.percentDelta === null
      ? `${sign}${formatValue(trend.absoluteDelta, metric)}`
      : `${sign}${trend.percentDelta.toFixed(1)}%`;
  return {
    kind: 'trend',
    direction: trend.direction,
    value,
    tone: trend.isGood === true ? 'good' : trend.isGood === false ? 'bad' : 'neutral',
    context,
  };
}
