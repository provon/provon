import type {
  FilterColumnDef,
  FilterCondition,
  FilterState,
} from '@provon/observability/list-filter';
import {
  completeFilterState,
  decodeFilterState,
  encodeFilterState,
  evaluateFilterState,
  isFilterConditionComplete,
} from '@provon/observability/list-filter';
import {
  defaultTimeRange,
  normalizeTimeRangeValue,
  parseCustomTimeRange,
  resolveTimeRange,
  timeRangePresets,
} from '@provon/observability/time-range';
import type { ActiveFilterSummary, ColumnSpec, FacetSpec, FacetState, FilterOption } from './types';

export function buildOptions(values: readonly string[]): FilterOption[] {
  const counts = new Map<string, number>();
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    counts.set(trimmed, (counts.get(trimmed) || 0) + 1);
  }

  return Array.from(counts.entries())
    .map(([value, count]) => ({ value, label: value, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))].sort((a, b) =>
    a.localeCompare(b),
  );
}

export function defaultVisibleColumnIds<Row>(columns: readonly ColumnSpec<Row>[]): string[] {
  return columns.filter((column) => column.defaultVisible).map((column) => column.id);
}

export function displayValueList(values: readonly string[]): string {
  return values.join(', ');
}

export function searchableText(values: readonly (string | null | undefined)[]): string {
  return values
    .filter((value): value is string => Boolean(value))
    .join(' ')
    .toLowerCase();
}

export interface DateRangeBounds {
  startMs: number;
  endMs: number;
}

/** Resolves a wire-level range value to absolute bounds. Empty values disable date filtering. */
export function dateRangeBounds(value: string | null | undefined): DateRangeBounds | null {
  if (!value) return null;
  const resolved = resolveTimeRange(value);
  return { startMs: resolved.startMs, endMs: resolved.endMs };
}

const presetDateRangeLabels: Record<string, string> = Object.fromEntries(
  timeRangePresets.map((option) => [option.value, option.label]),
);

const customRangeFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** Human label for a wire-level range value, including custom intervals. */
export function dateRangeLabel(value: string): string {
  const custom = parseCustomTimeRange(value);
  if (custom) {
    return `${customRangeFormatter.format(custom.startMs)} – ${customRangeFormatter.format(custom.endMs)}`;
  }
  const normalized = normalizeTimeRangeValue(value, defaultTimeRange);
  return presetDateRangeLabels[normalized] ?? normalized;
}

function hasActiveDateRange(value: string | null | undefined): boolean {
  if (!value) return false;
  return normalizeTimeRangeValue(value, defaultTimeRange) !== defaultTimeRange;
}

export function activeFilterCount(options: {
  query: string;
  dateRange: string;
  facetState: FacetState;
  filterState?: FilterState;
}): number {
  const facetCount = Object.values(options.facetState).reduce(
    (sum, values) => sum + values.length,
    0,
  );
  return (
    (options.query.trim().length > 0 ? 1 : 0) +
    (hasActiveDateRange(options.dateRange) ? 1 : 0) +
    facetCount +
    completeFilterState(options.filterState).length
  );
}

export function buildActiveFilterSummaries<Row>(options: {
  query: string;
  dateRange?: string;
  facetState: FacetState;
  facets: readonly FacetSpec<Row>[];
  filterState?: FilterState;
  filterColumns?: readonly FilterColumnDef[];
  includeDateRange?: boolean;
}): ActiveFilterSummary[] {
  const summaries: ActiveFilterSummary[] = [];
  const trimmedQuery = options.query.trim();

  if (trimmedQuery.length > 0) {
    summaries.push({
      id: 'search',
      kind: 'search',
      label: 'Search',
      value: trimmedQuery,
    });
  }

  if (
    options.includeDateRange !== false &&
    options.dateRange !== undefined &&
    hasActiveDateRange(options.dateRange)
  ) {
    summaries.push({
      id: 'dateRange',
      kind: 'date',
      label: 'Time',
      value: dateRangeLabel(options.dateRange),
    });
  }

  for (const facet of options.facets) {
    const selectedValues = options.facetState[facet.id] ?? [];
    if (selectedValues.length === 0) continue;
    const optionsByValue = new Map(facet.options.map((option) => [option.value, option]));
    for (const value of selectedValues) {
      const option = optionsByValue.get(value);
      summaries.push({
        id: `${facet.id}:${value}`,
        kind: 'facet',
        facetId: facet.id,
        facetValue: value,
        label: facet.title,
        value: option?.label ?? value,
      });
    }
  }

  const columnById = new Map((options.filterColumns ?? []).map((column) => [column.id, column]));
  for (const [index, condition] of (options.filterState ?? []).entries()) {
    if (!isFilterConditionComplete(condition)) continue;
    summaries.push({
      id: `condition:${index}`,
      kind: 'condition',
      conditionIndex: index,
      label: columnById.get(condition.column)?.label ?? condition.column,
      value: conditionSummaryValue(condition),
    });
  }

  return summaries;
}

export function applyDataViewFilters<Row>(
  rows: readonly Row[],
  options: {
    query: string;
    dateRange: string;
    facetState: FacetState;
    facets: readonly FacetSpec<Row>[];
    matchesQuery: (row: Row, normalizedQuery: string) => boolean;
    getStartedAt: (row: Row) => number;
    includeRow?: (row: Row) => boolean;
  },
): Row[] {
  const normalizedQuery = options.query.trim().toLowerCase();
  const bounds = dateRangeBounds(options.dateRange);

  return rows.filter((row) => {
    if (normalizedQuery.length > 0 && !options.matchesQuery(row, normalizedQuery)) return false;
    if (bounds) {
      const startedAt = options.getStartedAt(row);
      if (startedAt < bounds.startMs || startedAt > bounds.endMs) return false;
    }
    if (options.includeRow && !options.includeRow(row)) return false;

    for (const facet of options.facets) {
      const selected = options.facetState[facet.id];
      if (!selected || selected.length === 0) continue;
      if (facet.match && !facet.match(row, selected)) return false;
    }

    return true;
  });
}

export function pruneFacetState(state: FacetState): FacetState {
  const next: FacetState = {};
  for (const [key, values] of Object.entries(state)) {
    const prunedValues = [...new Set(values.filter(Boolean))];
    if (prunedValues.length > 0) next[key] = prunedValues;
  }
  return next;
}

export function encodeFacetState(state: FacetState): string {
  const pruned = pruneFacetState(state);
  return Object.keys(pruned).length === 0 ? '' : JSON.stringify(pruned);
}

export function decodeFacetState(value: string | null): FacetState {
  if (!value) return {};

  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const state: FacetState = {};
    for (const [key, rawValues] of Object.entries(parsed)) {
      if (!Array.isArray(rawValues)) continue;
      const values = rawValues.filter(
        (candidate): candidate is string => typeof candidate === 'string',
      );
      if (values.length > 0) state[key] = [...new Set(values)];
    }
    return state;
  } catch {
    return {};
  }
}

export function removeActiveFilterFromState(
  filter: ActiveFilterSummary,
  state: FacetState,
): FacetState {
  if (filter.kind !== 'facet' || !filter.facetId || !filter.facetValue) return state;

  const nextValues = (state[filter.facetId] ?? []).filter((value) => value !== filter.facetValue);
  const nextState = { ...state };
  if (nextValues.length === 0) {
    delete nextState[filter.facetId];
  } else {
    nextState[filter.facetId] = nextValues;
  }
  return nextState;
}

export function removeActiveConditionFromState(
  filter: ActiveFilterSummary,
  state: FilterState,
): FilterState {
  if (filter.kind !== 'condition' || filter.conditionIndex === undefined) return state;
  return state.filter((_, index) => index !== filter.conditionIndex);
}

export function encodeTypedFilterState(state: FilterState): string {
  return encodeFilterState(state);
}

export function decodeTypedFilterState(value: string | null): FilterState {
  return decodeFilterState(value);
}

export function applyTypedFilterState<Row>(
  rows: readonly Row[],
  state: FilterState,
  getValue: (row: Row, column: string) => string | number | null | readonly string[],
): Row[] {
  if (state.length === 0) return [...rows];
  return rows.filter((row) => evaluateFilterState(state, (column) => getValue(row, column)));
}

function conditionSummaryValue(condition: FilterCondition): string {
  if (condition.type === 'null') return condition.operator;
  if (Array.isArray(condition.value)) {
    return `${condition.operator} ${condition.value.join(', ')}`;
  }
  if (condition.type === 'datetime' && condition.value !== null) {
    return `${condition.operator} ${new Date(condition.value).toLocaleString()}`;
  }
  return `${condition.operator} ${condition.value ?? ''}`;
}
