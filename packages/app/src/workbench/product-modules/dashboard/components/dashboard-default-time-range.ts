import {
  allTimeRange,
  timeRangePresets,
  type TimeRangePreset,
} from '@provon/observability/time-range';
import { consoleTimeRangePresets } from '../../../../lib/preferences/time-range-preference.ts';

export type DashboardDefaultTimeRange = TimeRangePreset | typeof allTimeRange;
const defaultDashboardTimeRange = '7d' satisfies TimeRangePreset;

declare const __PROVON_DASHBOARD_DEFAULT_TIME_RANGE__: DashboardDefaultTimeRange;

export function resolveDashboardDefaultTimeRange(value?: string): DashboardDefaultTimeRange {
  const range = value?.trim();
  if (!range) return defaultDashboardTimeRange;
  if (range === allTimeRange) return allTimeRange;
  const preset = timeRangePresets.find((option) => option.value === range);
  if (preset) return preset.value;
  throw new Error(
    'Invalid PROVON_DASHBOARD_DEFAULT_TIME_RANGE: expected all or a time range preset',
  );
}

export function configuredDashboardDefaultTimeRange(): DashboardDefaultTimeRange {
  return typeof __PROVON_DASHBOARD_DEFAULT_TIME_RANGE__ === 'undefined'
    ? defaultDashboardTimeRange
    : __PROVON_DASHBOARD_DEFAULT_TIME_RANGE__;
}

export function dashboardTimeRangeOptions(range: DashboardDefaultTimeRange) {
  return range === allTimeRange
    ? [{ value: allTimeRange, label: 'All time', shortLabel: 'All' }, ...consoleTimeRangePresets]
    : consoleTimeRangePresets;
}
