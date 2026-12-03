/**
 * View-model for the Traces console.
 *
 * Splits pure data shaping (row construction, facet definitions, column
 * definitions) out of the Svelte component so the component can stay focused
 * on UI wiring.
 */
import {
  applyTypedFilterState,
  applyDataViewFilters,
  buildOptions,
  defaultVisibleColumnIds,
  displayValueList,
  searchableText,
} from '$lib/components/data-views/filter-model';
import type {
  ColumnSpec,
  FacetSpec,
  FacetState,
  FilterOption,
} from '$lib/components/data-views/types';
import {
  TRACE_LIST_FACETS,
  TRACE_LIST_VIEW,
  type TraceListFilterSpec,
} from '@provon/observability/trace-summary/list-view';
import {
  encodeFilterState,
  type FilterColumnDef,
  type FilterFieldValue,
  type FilterState,
} from '@provon/observability/list-filter';
import type { ListTracesParams } from '$lib/api/traces';
import type { TraceStatus } from '@provon/observability/conversation/trace-snapshot';
import type { TraceListItem } from '$lib/api/observability-read-model';

export interface TraceConsoleRow {
  key: string;
  trace: TraceListItem;
  startedAt: number;
  name: string;
  traceId: string;
  status: TraceStatus;
  environment: string;
  environmentValues: string[];
  type: string;
  typeValues: string[];
  modelId: string;
  modelValues: string[];
  provider: string;
  providerValues: string[];
  agent: string;
  agentValues: string[];
  workflow: string;
  workflowValues: string[];
  guardrailRuleValues: string[];
  userId: string;
  userDetailIds: string[];
  conversationId: string;
  conversationDetailIds: string[];
  latencyMs: number | null;
  cost: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  spanCount: number;
  errorSpanCount: number;
  statusMessage: string;
  searchable: string;
  input: string | null;
  output: string | null;
}

export type TraceConsoleViewState = 'loading' | 'empty' | 'data';

/**
 * Keep the table and filter sidebar mounted during interactive refreshes.
 * Replacing them with a loading/empty view makes the control that initiated
 * a filter change disappear until the request settles (or forever if it stalls).
 */
export function traceConsoleViewState(options: {
  loading: boolean;
  traceCount: number;
  showFilters: boolean;
  hasActiveFilters: boolean;
}): TraceConsoleViewState {
  if (options.traceCount > 0 || options.showFilters || options.hasActiveFilters) return 'data';
  return options.loading ? 'loading' : 'empty';
}

const HIDDEN_TRACE_LIST_COLUMN_IDS = new Set(['status', 'type']);

export const traceColumns: ColumnSpec<TraceConsoleRow>[] = TRACE_LIST_VIEW.columns
  .filter((column) => !HIDDEN_TRACE_LIST_COLUMN_IDS.has(column.id))
  .map((column) => ({
    id: column.id,
    label: column.label,
    defaultVisible: column.defaultVisible,
    ...(column.numeric ? { numeric: true } : {}),
    ...(column.size !== undefined ? { size: column.size } : {}),
  }));

export function defaultVisibleTraceColumns(): string[] {
  return defaultVisibleColumnIds(traceColumns);
}

export const traceFilterColumns: FilterColumnDef[] = [
  { id: 'name', label: 'Name', type: 'stringOptions', param: 'name' },
  { id: 'model', label: 'Model', type: 'arrayOptions', param: 'model', optionsKey: 'modelValues' },
  {
    id: 'provider',
    label: 'Provider',
    type: 'arrayOptions',
    param: 'provider',
    optionsKey: 'providerValues',
  },
  { id: 'agent', label: 'Agent', type: 'arrayOptions', param: 'agent', optionsKey: 'agentValues' },
  {
    id: 'workflow',
    label: 'Workflow',
    type: 'arrayOptions',
    param: 'workflow',
    optionsKey: 'workflowValues',
  },
  {
    id: 'guardrail_rules',
    label: 'Guardrail rules',
    type: 'arrayOptions',
    param: 'guardrail_rules',
    optionsKey: 'guardrailRuleValues',
  },
  { id: 'userId', label: 'User ID', type: 'stringOptions', param: 'userId' },
  {
    id: 'conversationId',
    label: 'Conversation ID',
    type: 'stringOptions',
    param: 'conversationId',
  },
  {
    id: 'environment',
    label: 'Environment',
    type: 'arrayOptions',
    param: 'environment',
    optionsKey: 'environmentValues',
  },
  { id: 'type', label: 'Type', type: 'arrayOptions', param: 'type', optionsKey: 'typeValues' },
  { id: 'input_preview', label: 'Input contains', type: 'string', param: 'input_preview' },
  { id: 'output_preview', label: 'Output contains', type: 'string', param: 'output_preview' },
  { id: 'duration_ms', label: 'Duration (ms)', type: 'number', param: 'duration_ms' },
  { id: 'total_cost_usd', label: 'Cost (USD)', type: 'number', param: 'total_cost_usd' },
  { id: 'total_tokens', label: 'Total tokens', type: 'number', param: 'total_tokens' },
  { id: 'input_tokens', label: 'Input tokens', type: 'number', param: 'input_tokens' },
  { id: 'output_tokens', label: 'Output tokens', type: 'number', param: 'output_tokens' },
  { id: 'span_count', label: 'Span count', type: 'number', param: 'span_count' },
  { id: 'error_span_count', label: 'Error span count', type: 'number', param: 'error_span_count' },
  { id: 'started_at', label: 'Started at', type: 'datetime', param: 'started_at' },
];

const TRACE_LEVEL_LABELS: Record<string, string> = {
  ok: 'OK',
  attention: 'Attention',
  error: 'Error',
  unknown: 'Unknown',
};

/**
 * Resolve the array of values a facet matches against for a given row. Array
 * facets read the `*Values` rollup arrays; scalar/level facets read a single
 * field wrapped in an array so the match logic is uniform.
 */
function facetRowValues(facet: TraceListFilterSpec, row: TraceConsoleRow): string[] {
  if (facet.kind === 'array') {
    switch (facet.id) {
      case 'guardrail_rules':
        return row.guardrailRuleValues;
      case 'environment':
        return row.environmentValues;
      case 'type':
        return row.typeValues;
      case 'model':
        return row.modelValues;
      case 'provider':
        return row.providerValues;
      case 'agent':
        return row.agentValues;
      case 'workflow':
        return row.workflowValues;
      default:
        return [];
    }
  }
  switch (facet.id) {
    case 'level':
      return [row.status];
    case 'name':
      return [row.name];
    case 'userId':
      return row.userDetailIds.length > 0 ? row.userDetailIds : [row.userId];
    case 'conversationId':
      return row.conversationDetailIds.length > 0
        ? row.conversationDetailIds
        : [row.conversationId];
    default:
      return [];
  }
}

export function buildTraceFacets(rows: readonly TraceConsoleRow[]): FacetSpec<TraceConsoleRow>[] {
  return TRACE_LIST_FACETS.map((facet) => {
    const optionValues = rows.flatMap((row) => facetRowValues(facet, row));
    let options: FilterOption[] = buildOptions(optionValues);
    if (facet.kind === 'level') {
      options = options.map((option) => ({
        ...option,
        label: TRACE_LEVEL_LABELS[option.value] ?? option.label,
      }));
    }
    return {
      id: facet.id,
      title: facet.title,
      options,
      match: (row, selected) =>
        facetRowValues(facet, row).some((value) => selected.includes(value)),
    };
  });
}

const TRACE_LEVEL_VALUES = new Set<NonNullable<ListTracesParams['level']>[number]>([
  'ok',
  'error',
  'unknown',
]);

function normalizeFacetValues(values: string[] | undefined): string[] | undefined {
  const normalized = [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeLevelValues(values: string[] | undefined): ListTracesParams['level'] {
  const levels: NonNullable<ListTracesParams['level']> = [];
  for (const value of values ?? []) {
    const normalized = value.trim().toLowerCase();
    if (TRACE_LEVEL_VALUES.has(normalized as NonNullable<ListTracesParams['level']>[number])) {
      levels.push(normalized as NonNullable<ListTracesParams['level']>[number]);
    }
  }
  return levels.length > 0 ? [...new Set(levels)] : undefined;
}

export function traceFilterStateForApi(
  state: FilterState,
  options: { fallbackUserId?: string | null } = {},
): Partial<ListTracesParams> {
  const filters = [...state];
  if (
    options.fallbackUserId &&
    !filters.some((condition) => condition.column === 'userId' || condition.column === 'user_id')
  ) {
    filters.push({
      type: 'stringOptions',
      column: 'userId',
      operator: 'any of',
      value: [options.fallbackUserId],
    });
  }
  const filter = encodeFilterState(filters);
  return filter ? { filter } : {};
}

export function traceFacetStateToFilterState(
  state: FacetState,
  options: { fallbackUserId?: string | null } = {},
): { level?: ListTracesParams['level']; filters: FilterState } {
  const filters: FilterState = [];
  let level: ListTracesParams['level'];
  for (const facet of TRACE_LIST_FACETS) {
    const selected =
      facet.id === 'userId' && (state.userId?.length ?? 0) === 0 && options.fallbackUserId
        ? [options.fallbackUserId]
        : state[facet.id];
    if (facet.kind === 'level') {
      level = normalizeLevelValues(selected);
      continue;
    }
    const values = normalizeFacetValues(selected);
    if (!values) continue;
    filters.push(
      facet.kind === 'array'
        ? { type: 'arrayOptions', column: facet.id, operator: 'any of', value: values }
        : { type: 'stringOptions', column: facet.id, operator: 'any of', value: values },
    );
  }
  return { level, filters };
}

export function applyTraceFilters(
  rows: readonly TraceConsoleRow[],
  options: {
    query: string;
    dateRange: string;
    facetState: FacetState;
    filterState?: FilterState;
    facets: readonly FacetSpec<TraceConsoleRow>[];
  },
): TraceConsoleRow[] {
  const filteredRows = applyDataViewFilters(rows, {
    query: options.query,
    dateRange: options.dateRange,
    facetState: options.facetState,
    facets: options.facets,
    matchesQuery: (row, normalizedQuery) => row.searchable.includes(normalizedQuery),
    getStartedAt: (row) => row.startedAt,
  });
  return applyTypedFilterState(filteredRows, options.filterState ?? [], traceFilterValue);
}

export function tracesToRows(traces: readonly TraceListItem[]): TraceConsoleRow[] {
  return traces.map((trace) => traceToRow(trace));
}

export function traceFilterValue(row: TraceConsoleRow, column: string): FilterFieldValue {
  switch (column) {
    case 'guardrail_rules':
      return row.guardrailRuleValues;
    case 'name':
    case 'root_span_name':
      return row.name;
    case 'model':
    case 'models':
      return row.modelValues;
    case 'provider':
    case 'providers':
      return row.providerValues;
    case 'agent':
    case 'agents':
      return row.agentValues;
    case 'workflow':
    case 'workflows':
      return row.workflowValues;
    case 'userId':
    case 'user_id':
      return row.userDetailIds.length > 0 ? row.userDetailIds : row.userId;
    case 'conversationId':
    case 'conversation_id':
      return row.conversationDetailIds.length > 0 ? row.conversationDetailIds : row.conversationId;
    case 'environment':
    case 'environments':
      return row.environmentValues;
    case 'type':
    case 'types':
      return row.typeValues;
    case 'input_preview':
      return row.input;
    case 'output_preview':
      return row.output;
    case 'duration_ms':
      return row.latencyMs;
    case 'total_cost_usd':
      return row.cost;
    case 'total_tokens':
      return row.totalTokens;
    case 'input_tokens':
      return row.inputTokens;
    case 'output_tokens':
      return row.outputTokens;
    case 'span_count':
      return row.spanCount;
    case 'error_span_count':
      return row.errorSpanCount;
    case 'started_at':
      return row.startedAt;
    default:
      return null;
  }
}

function traceToRow(trace: TraceListItem): TraceConsoleRow {
  const statusMessage =
    trace.status === 'ok'
      ? 'OK'
      : trace.status === 'unknown'
        ? 'Status unknown'
        : `${trace.errorSpanCount} error span(s)`;
  const environmentValues = trace.environments;
  const typeValues = trace.types;
  const modelValues = trace.models;
  const modelId = displayValueList(modelValues);
  const providerValues = trace.providers;
  const agentValues = trace.agents;
  const workflowValues = trace.workflows;
  const userId = trace.userId ?? trace.userHash ?? '';
  const userDetailIds = userId ? [userId] : [];
  const conversationId = trace.conversationId ?? '';
  const conversationDetailIds = conversationId ? [conversationId] : [];
  const base = {
    key: trace.key,
    trace,
    startedAt: trace.startedAt,
    name: trace.rootSpanName,
    traceId: trace.traceId ?? '',
    status: trace.status,
    environment: displayValueList(environmentValues),
    environmentValues,
    type: displayValueList(typeValues),
    typeValues,
    modelId,
    modelValues,
    provider: displayValueList(providerValues),
    providerValues,
    agent: displayValueList(agentValues),
    agentValues,
    workflow: displayValueList(workflowValues),
    workflowValues,
    guardrailRuleValues: trace.guardrailRules,
    userId,
    userDetailIds,
    conversationId,
    conversationDetailIds,
    latencyMs: trace.durationMs,
    cost: trace.totalCost,
    totalTokens: trace.totalTokens,
    inputTokens: trace.inputTokens,
    outputTokens: trace.outputTokens,
    spanCount: trace.spanCount,
    errorSpanCount: trace.errorSpanCount,
    statusMessage,
    input: trace.inputPreview,
    output: trace.outputPreview,
  } satisfies Omit<TraceConsoleRow, 'searchable'>;
  return {
    ...base,
    searchable: searchableText([
      base.traceId,
      base.name,
      base.environment,
      base.type,
      base.modelId,
      base.provider,
      base.agent,
      base.workflow,
      ...trace.providers,
      ...trace.agents,
      ...trace.workflows,
      base.userId,
      base.conversationId,
      ...base.userDetailIds,
      ...base.conversationDetailIds,
      base.status,
      base.statusMessage,
      trace.inputPreview ?? '',
      trace.outputPreview ?? '',
    ]),
  };
}
