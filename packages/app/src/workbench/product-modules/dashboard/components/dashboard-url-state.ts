import { patchCurrentUrlSearchParams, setOrDeleteSearchParam } from '$lib/utils/url-query';
import { defaultTimeRange } from '@provon/observability/time-range';
import {
  normalizeDashboardRange,
  writeDashboardPageFiltersToSearchParams,
  type DashboardPageFilters,
} from './dashboard-filter-model';

/** Keep URL normalization out of the initial CSR mount until the router is ready. */
export function syncDashboardUrl(
  navigationReady: boolean,
  range: string,
  pageFilters: DashboardPageFilters,
): void {
  if (!navigationReady) return;
  const normalizedRange = normalizeDashboardRange(range);
  patchCurrentUrlSearchParams((params) => {
    setOrDeleteSearchParam(
      params,
      'range',
      normalizedRange === defaultTimeRange ? null : normalizedRange,
    );
    writeDashboardPageFiltersToSearchParams(params, pageFilters);
  });
}
