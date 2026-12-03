import {
  decodeFilterState,
  encodeFilterState,
  type FilterState,
} from '@provon/observability/list-filter';
import {
  defaultTimeRange,
  encodeCustomTimeRange,
  normalizeTimeRangeValue,
  parseCustomTimeRange,
} from '@provon/observability/time-range';
import { isTraceSearchMode, type TraceSearchMode } from './trace-search-scope';
import { setOrDeleteSearchParam } from '$lib/utils/url-search-params';

export type TraceFacetState = Record<string, string[]>;

export interface TraceQueryState {
  query: string;
  searchMode: TraceSearchMode;
  dateRange: string;
  facetState: TraceFacetState;
  filterState: FilterState;
}

export const traceQueryParamKeys = {
  query: 'q',
  searchMode: 'scope',
  range: 'range',
  from: 'from',
  to: 'to',
  filter: 'filter',
} as const;

const facetParamById: Readonly<Record<string, string>> = {
  level: 'status',
  name: 'name',
  model: 'model',
  provider: 'provider',
  agent: 'agent',
  workflow: 'workflow',
  userId: 'user',
  conversationId: 'conversation',
  environment: 'environment',
  type: 'type',
};

export function readTraceQueryState(params: URLSearchParams): TraceQueryState {
  const query = params.get(traceQueryParamKeys.query)?.trim() ?? '';
  const requestedSearchMode = params.get(traceQueryParamKeys.searchMode);
  const searchMode = query && isTraceSearchMode(requestedSearchMode) ? requestedSearchMode : 'all';

  return {
    query,
    searchMode,
    dateRange: readDateRange(params),
    facetState: readFacetState(params),
    filterState: decodeFilterState(params.get(traceQueryParamKeys.filter)),
  };
}

export function writeTraceQueryState(params: URLSearchParams, state: TraceQueryState): void {
  const query = state.query.trim();
  const searchMode = state.searchMode;
  setOrDeleteSearchParam(params, traceQueryParamKeys.query, query);
  setOrDeleteSearchParam(
    params,
    traceQueryParamKeys.searchMode,
    query && searchMode !== 'all' ? searchMode : null,
  );
  writeDateRange(params, state.dateRange);
  writeFacetState(params, state.facetState);
  setOrDeleteSearchParam(params, traceQueryParamKeys.filter, encodeFilterState(state.filterState));
}

function readDateRange(params: URLSearchParams): string {
  const fromMs = parseDateBoundary(params.get(traceQueryParamKeys.from));
  const toMs = parseDateBoundary(params.get(traceQueryParamKeys.to));
  if (fromMs !== null && toMs !== null) return encodeCustomTimeRange(fromMs, toMs);
  return normalizeTimeRangeValue(params.get(traceQueryParamKeys.range), defaultTimeRange);
}

function writeDateRange(params: URLSearchParams, value: string): void {
  const customRange = parseCustomTimeRange(value);
  if (customRange) {
    params.delete(traceQueryParamKeys.range);
    params.set(traceQueryParamKeys.from, new Date(customRange.startMs).toISOString());
    params.set(traceQueryParamKeys.to, new Date(customRange.endMs).toISOString());
    return;
  }

  params.set(traceQueryParamKeys.range, normalizeTimeRangeValue(value, defaultTimeRange));
  params.delete(traceQueryParamKeys.from);
  params.delete(traceQueryParamKeys.to);
}

function readFacetState(params: URLSearchParams): TraceFacetState {
  const state: TraceFacetState = {};
  for (const [facetId, paramKey] of Object.entries(facetParamById)) {
    const values = [
      ...new Set(
        params
          .getAll(paramKey)
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ];
    if (values.length > 0) state[facetId] = values;
  }
  return state;
}

function writeFacetState(params: URLSearchParams, state: TraceFacetState): void {
  for (const [facetId, paramKey] of Object.entries(facetParamById)) {
    params.delete(paramKey);
    const values = [
      ...new Set((state[facetId] ?? []).map((value) => value.trim()).filter(Boolean)),
    ];
    for (const value of values) params.append(paramKey, value);
  }
}

function parseDateBoundary(value: string | null): number | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}
