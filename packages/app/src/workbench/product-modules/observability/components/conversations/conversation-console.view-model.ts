/**
 * View-model for the conversation (trace) console.
 *
 * Pure data shaping split out of the component: one row per conversation
 * instead of one per trace. The conversation list is the entry point into the
 * trace detail view, which opens in the Trajectory view.
 */
import {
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
  CONVERSATION_LIST_FACETS,
  CONVERSATION_LIST_VIEW,
  type TraceListFilterSpec,
} from '@provon/observability/trace-summary/list-view';
import {
  encodeFilterState,
  type FilterColumnDef,
  type FilterState,
} from '@provon/observability/list-filter';
import type { ListConversationsParams } from '$lib/api/traces';
import type { TraceStatus } from '@provon/observability/conversation/trace-snapshot';
import type { ConversationListItem } from '$lib/api/observability-read-model';

export type ConversationConsoleViewState = 'loading' | 'empty' | 'data';

/**
 * Keep the current rows on screen during interactive refreshes; only an empty
 * list swaps to the skeleton or the empty state. A settled zero-row result is
 * an empty state rather than a table with a "0–0" footer.
 */
export function conversationConsoleViewState(options: {
  loading: boolean;
  conversationCount: number;
}): ConversationConsoleViewState {
  if (options.loading) return options.conversationCount > 0 ? 'data' : 'loading';
  return options.conversationCount > 0 ? 'data' : 'empty';
}

export interface ConversationConsoleRow {
  key: string;
  conversation: ConversationListItem;
  conversationId: string;
  status: TraceStatus;
  startedAt: number;
  finishedAt: number | null;
  latencyMs: number | null;
  traceCount: number;
  spanCount: number;
  errorSpanCount: number;
  cost: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  modelId: string;
  modelValues: string[];
  userId: string;
  userValues: string[];
  statusMessage: string;
  input: string | null;
  output: string | null;
  searchable: string;
}

/**
 * Columns that are declared on the list view for filtering/faceting but must
 * not appear as table columns. `status` is rendered by the console's
 * `indexContent` slot on the leading index column.
 */
const HIDDEN_CONVERSATION_LIST_COLUMN_IDS = new Set(['status']);

export const conversationColumns: ColumnSpec<ConversationConsoleRow>[] =
  CONVERSATION_LIST_VIEW.columns
    .filter((column) => !HIDDEN_CONVERSATION_LIST_COLUMN_IDS.has(column.id))
    .map((column) => ({
      id: column.id,
      label: column.label,
      defaultVisible: column.defaultVisible,
      ...(column.numeric ? { numeric: true } : {}),
      ...(column.size !== undefined ? { size: column.size } : {}),
    }));

export function defaultVisibleConversationColumns(): string[] {
  return defaultVisibleColumnIds(conversationColumns);
}

export const conversationFilterColumns: FilterColumnDef[] = [
  {
    id: 'conversationId',
    label: 'Conversation ID',
    type: 'string',
    param: 'conversationId',
  },
  { id: 'model', label: 'Model', type: 'arrayOptions', param: 'model', optionsKey: 'modelValues' },
  {
    id: 'userId',
    label: 'User ID',
    type: 'arrayOptions',
    param: 'userId',
    optionsKey: 'userValues',
  },
  { id: 'duration_ms', label: 'Duration (ms)', type: 'number', param: 'duration_ms' },
  { id: 'total_cost_usd', label: 'Cost (USD)', type: 'number', param: 'total_cost_usd' },
  { id: 'total_tokens', label: 'Total tokens', type: 'number', param: 'total_tokens' },
  { id: 'input_tokens', label: 'Input tokens', type: 'number', param: 'input_tokens' },
  { id: 'output_tokens', label: 'Output tokens', type: 'number', param: 'output_tokens' },
  { id: 'trace_count', label: 'Turns', type: 'number', param: 'trace_count' },
  { id: 'span_count', label: 'Span count', type: 'number', param: 'span_count' },
  { id: 'error_span_count', label: 'Error span count', type: 'number', param: 'error_span_count' },
  { id: 'started_at', label: 'Started at', type: 'datetime', param: 'started_at' },
];

const CONVERSATION_LEVEL_LABELS: Record<string, string> = {
  ok: 'OK',
  error: 'Error',
  unknown: 'Unknown',
};

function facetRowValues(facet: TraceListFilterSpec, row: ConversationConsoleRow): string[] {
  if (facet.kind === 'array') {
    if (facet.id === 'model') return row.modelValues;
    if (facet.id === 'userId') return row.userValues;
    return [];
  }
  switch (facet.id) {
    case 'level':
      return [row.status];
    default:
      return [];
  }
}

export function buildConversationFacets(
  rows: readonly ConversationConsoleRow[],
): FacetSpec<ConversationConsoleRow>[] {
  return CONVERSATION_LIST_FACETS.map((facet) => {
    const optionValues = rows.flatMap((row) => facetRowValues(facet, row));
    let options: FilterOption[] = buildOptions(optionValues);
    if (facet.kind === 'level') {
      options = options.map((option) => ({
        ...option,
        label: CONVERSATION_LEVEL_LABELS[option.value] ?? option.label,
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

function normalizeFacetValues(values: string[] | undefined): string[] | undefined {
  const normalized = [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
  return normalized.length > 0 ? normalized : undefined;
}

/**
 * Encodes the typed filter state for the API, forcing the user scope when the
 * console is scoped to one user and the user has not filtered by user himself.
 */
export function conversationFilterStateForApi(
  state: FilterState,
  options: { fallbackUserId?: string | null } = {},
): Partial<ListConversationsParams> {
  const filters = [...state];
  if (
    options.fallbackUserId &&
    !filters.some((condition) => condition.column === 'userId' || condition.column === 'user_id')
  ) {
    filters.push({
      type: 'arrayOptions',
      column: 'userId',
      operator: 'any of',
      value: [options.fallbackUserId],
    });
  }
  const filter = encodeFilterState(filters);
  return filter ? { filter } : {};
}

export function conversationFacetStateToFilterState(
  state: FacetState,
  options: { fallbackUserId?: string | null } = {},
): { filters: FilterState } {
  const filters: FilterState = [];
  for (const facet of CONVERSATION_LIST_FACETS) {
    const selected =
      facet.id === 'userId' && (state.userId?.length ?? 0) === 0 && options.fallbackUserId
        ? [options.fallbackUserId]
        : state[facet.id];
    const values = normalizeFacetValues(selected);
    if (!values) continue;
    if (facet.kind === 'level') {
      filters.push({
        type: 'stringOptions',
        column: 'status',
        operator: 'any of',
        value: values.map((value) => value.toUpperCase()),
      });
      continue;
    }
    filters.push(
      facet.kind === 'array'
        ? { type: 'arrayOptions', column: facet.id, operator: 'any of', value: values }
        : { type: 'stringOptions', column: facet.id, operator: 'any of', value: values },
    );
  }
  return { filters };
}

export function conversationsToRows(
  conversations: readonly ConversationListItem[],
): ConversationConsoleRow[] {
  return conversations.map((conversation) => conversationToRow(conversation));
}

function conversationToRow(conversation: ConversationListItem): ConversationConsoleRow {
  const statusMessage =
    conversation.errorSpanCount > 0 ? `${conversation.errorSpanCount} error span(s)` : 'OK';
  const conversationId = conversation.conversationId ?? '';
  const modelValues = conversation.models;
  const userValues = conversation.userIds;
  const base = {
    key: conversation.key,
    conversation,
    conversationId,
    status: conversation.status,
    startedAt: conversation.startedAt,
    finishedAt: conversation.finishedAt,
    latencyMs: conversation.durationMs,
    traceCount: conversation.traceCount,
    spanCount: conversation.spanCount,
    errorSpanCount: conversation.errorSpanCount,
    cost: conversation.totalCostUsd,
    totalTokens: conversation.totalTokens,
    inputTokens: conversation.inputTokens,
    outputTokens: conversation.outputTokens,
    modelId: displayValueList(modelValues),
    modelValues,
    userId: displayValueList(userValues),
    userValues,
    statusMessage,
    input: conversation.inputPreview,
    output: conversation.outputPreview,
  } satisfies Omit<ConversationConsoleRow, 'searchable'>;
  return {
    ...base,
    searchable: searchableText([
      base.conversationId,
      base.modelId,
      base.userId,
      ...modelValues,
      ...userValues,
      base.status,
      base.statusMessage,
      base.input ?? '',
      base.output ?? '',
    ]),
  };
}
