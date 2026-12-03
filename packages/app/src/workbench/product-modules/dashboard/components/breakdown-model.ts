import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
import { formatValue, widgetDimension } from './widget-config';

export type BreakdownTone = 'neutral' | 'danger' | 'warning' | 'info' | 'success';

/** Dot and segment tones shared by summaries and ranked lists. */
export const breakdownToneDotClass: Record<BreakdownTone, string> = {
  danger: 'bg-destructive',
  warning: 'bg-warning',
  info: 'bg-info',
  success: 'bg-success',
  neutral: 'bg-muted-foreground',
};
export interface BreakdownItem {
  key: string;
  label: string;
  metaLabel: string;
  value: number | null;
  formattedValue: string;
  valueLabel: string;
  tone: BreakdownTone;
  source: Record<string, unknown>;
}

const severityLabels: Record<string, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

/** Query-result projection shared by summaries and lists. No query rewriting. */
export function createBreakdownItems(
  widget: QueryWidgetDefinition,
  rows: Record<string, unknown>[],
): BreakdownItem[] {
  const dimensions = widget.config.query.dimensions ?? [];
  const dimension = widgetDimension(widget);
  return rows.map((source, index) => {
    const rawKey =
      source.group_key ??
      dimensions
        .map((field, i) => source[field] ?? source[`dimension_${i}_key`] ?? 'Unknown')
        .join(' / ');
    const key = String(rawKey ?? 'Unknown');
    const numeric =
      source.metric_value === null || source.metric_value === undefined
        ? NaN
        : Number(source.metric_value);
    const value = Number.isFinite(numeric) ? numeric : null;
    const finding = widget.config.query.view === 'findings' && dimension === 'finding';
    const severity = String(source.severity ?? '');
    const label = String(
      source.title ??
        source.label ??
        (dimension === 'severity' ? (severityLabels[key] ?? key) : key),
    );
    return {
      key: `${key}:${index}`,
      label: dimension === 'severity' ? (severityLabels[label] ?? label) : label,
      metaLabel: finding ? (severityLabels[severity] ?? severity) : '',
      value,
      formattedValue: value === null ? '—' : formatValue(value, widget.config.query.metric),
      valueLabel: finding ? `${value ?? '—'} ${value === 1 ? 'session' : 'sessions'}` : '',
      tone: breakdownTone(dimension === 'severity' ? key : severity || key),
      source,
    };
  });
}

/** A missing value must not silently become zero or a fabricated total. */
export function breakdownTotal(items: BreakdownItem[]): number | null {
  if (items.some((item) => item.value === null)) return null;
  return items.reduce((total, item) => total + item.value!, 0);
}

function breakdownTone(value: string): BreakdownTone {
  switch (value.trim().toLowerCase()) {
    case 'critical':
    case 'high':
    case 'error':
    case 'failed':
    case 'fail':
      return 'danger';
    case 'medium':
      return 'warning';
    case 'low':
      return 'info';
    case 'ok':
    case 'success':
    case 'succeeded':
      return 'success';
    default:
      return 'neutral';
  }
}
