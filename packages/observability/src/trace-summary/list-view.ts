/**
 * Trace list view contract (browser-safe).
 *
 * Single source of truth for the trace-summary list view: which high-frequency
 * fields are shown as columns, and which fields are exposed as facets. The
 * browser derives its column specs and facet specs from this declaration so the
 * two never drift apart.
 *
 * This mode is intentionally span-rollup level (one row per trace) and is
 * distinct from the span-level `SPANS_OBSERVABILITY_VIEW` used by dashboard
 * widgets. It must stay free of store, SQL, or runtime dependencies.
 */

/**
 * Filter matching semantics for a trace-list field.
 *
 * - `array`: rollup column holds a string[] (e.g. models/providers/agents);
 *   a value matches when it is a member of that array (`list_contains` server-side).
 * - `exact`: rollup column holds a single scalar matched by equality.
 * - `level`: special status filter mapped to error/ok/unknown server-side.
 */
export type TraceListFilterKind = 'array' | 'exact' | 'level';

export interface TraceListFilterSpec {
  /**
   * Facet id. Also the facet-state key and the base used to read values from a
   * row: `row[id]` for `exact`/`level`, `row[`${id}Values`]` for `array`.
   */
  id: string;
  /** Sidebar facet title. */
  title: string;
  kind: TraceListFilterKind;
}

export interface TraceListColumnSpec {
  /** Column id; also the key read from a trace-list row for cell content. */
  id: string;
  label: string;
  /** Right-aligned numeric column. */
  numeric?: boolean;
  /** Preferred column width in px. */
  size?: number;
  /** Whether the column is visible by default. */
  defaultVisible: boolean;
  /** Filter contributed by this field, if any. */
  filter?: TraceListFilterSpec;
}

export interface TraceListViewDeclaration {
  id: 'trace_list';
  label: string;
  columns: TraceListColumnSpec[];
}

export const TRACE_LIST_VIEW: TraceListViewDeclaration = {
  id: 'trace_list',
  label: 'Sessions',
  columns: [
    {
      id: 'status',
      label: 'Status',
      defaultVisible: true,
      filter: { id: 'level', title: 'Status', kind: 'level' },
    },
    { id: 'input', label: 'Input', defaultVisible: true, size: 320 },
    { id: 'output', label: 'Output', defaultVisible: true, size: 320 },
    {
      id: 'name',
      label: 'Name',
      defaultVisible: true,
      size: 220,
      filter: { id: 'name', title: 'Name', kind: 'exact' },
    },
    { id: 'startedAt', label: 'Start time', defaultVisible: true },
    { id: 'latency', label: 'Duration', numeric: true, defaultVisible: true },
    { id: 'traceId', label: 'Trace ID', defaultVisible: false, size: 160 },
    {
      id: 'conversationId',
      label: 'Conversation ID',
      defaultVisible: false,
      filter: {
        id: 'conversationId',
        title: 'Conversation ID',
        kind: 'exact',
      },
    },
    {
      id: 'userId',
      label: 'User ID',
      defaultVisible: false,
      filter: { id: 'userId', title: 'User ID', kind: 'exact' },
    },
    {
      id: 'modelId',
      label: 'Model',
      defaultVisible: true,
      size: 220,
      filter: { id: 'model', title: 'Model', kind: 'array' },
    },
    { id: 'totalTokens', label: 'Tokens', numeric: true, defaultVisible: true },
    { id: 'cost', label: 'Cost', numeric: true, defaultVisible: true },
    {
      id: 'agent',
      label: 'Agent',
      defaultVisible: true,
      size: 160,
      filter: { id: 'agent', title: 'Agent', kind: 'array' },
    },
    {
      id: 'provider',
      label: 'Provider',
      defaultVisible: true,
      filter: { id: 'provider', title: 'Provider', kind: 'array' },
    },
    {
      id: 'workflow',
      label: 'Workflow',
      defaultVisible: false,
      filter: { id: 'workflow', title: 'Workflow', kind: 'array' },
    },
    {
      id: 'environment',
      label: 'Environment',
      defaultVisible: true,
      filter: { id: 'environment', title: 'Environment', kind: 'array' },
    },
    {
      id: 'type',
      label: 'Type',
      defaultVisible: true,
      filter: { id: 'type', title: 'Type', kind: 'array' },
    },
    { id: 'inputTokens', label: 'Input Tokens', numeric: true, defaultVisible: false },
    { id: 'outputTokens', label: 'Output Tokens', numeric: true, defaultVisible: false },
    { id: 'spans', label: 'Spans', numeric: true, defaultVisible: false },
  ],
};

/** Ordered facets, including derived filter-only fields that do not need a table column. */
export const TRACE_LIST_FACETS: TraceListFilterSpec[] = [
  ...TRACE_LIST_VIEW.columns
    .map((column) => column.filter)
    .filter((filter): filter is TraceListFilterSpec => filter !== undefined),
  { id: 'guardrail_rules', title: 'Guardrail rules', kind: 'array' },
];

export interface ConversationListViewDeclaration {
  id: 'conversation_list';
  label: string;
  columns: TraceListColumnSpec[];
}

/**
 * Conversation (session) list view contract.
 *
 * One row per conversation, rolled up from its traces. It reuses the trace-list
 * column and filter shapes because the views share the same table, facet and
 * filter machinery; only the field set differs — a conversation has a turn count
 * and a duration spanning its traces, and no single trace id, span name or type.
 */
export const CONVERSATION_LIST_VIEW: ConversationListViewDeclaration = {
  id: 'conversation_list',
  label: 'Sessions',
  columns: [
    {
      id: 'status',
      label: 'Status',
      defaultVisible: true,
      filter: { id: 'level', title: 'Status', kind: 'level' },
    },
    { id: 'conversationId', label: 'Conversation ID', defaultVisible: true, size: 220 },
    { id: 'input', label: 'Input', defaultVisible: true, size: 320 },
    { id: 'output', label: 'Output', defaultVisible: true, size: 320 },
    { id: 'startedAt', label: 'Start time', defaultVisible: true },
    { id: 'latency', label: 'Duration', numeric: true, defaultVisible: true },
    { id: 'traceCount', label: 'Turns', numeric: true, defaultVisible: true },
    {
      id: 'modelId',
      label: 'Model',
      defaultVisible: true,
      size: 220,
      filter: { id: 'model', title: 'Model', kind: 'array' },
    },
    { id: 'totalTokens', label: 'Tokens', numeric: true, defaultVisible: true },
    { id: 'cost', label: 'Cost', numeric: true, defaultVisible: true },
    {
      id: 'userId',
      label: 'User ID',
      defaultVisible: false,
      filter: { id: 'userId', title: 'User ID', kind: 'array' },
    },
    { id: 'inputTokens', label: 'Input Tokens', numeric: true, defaultVisible: false },
    { id: 'outputTokens', label: 'Output Tokens', numeric: true, defaultVisible: false },
    { id: 'spans', label: 'Spans', numeric: true, defaultVisible: false },
    { id: 'finishedAt', label: 'End time', defaultVisible: false },
  ],
};

/** Ordered facet specs for the conversation list. */
export const CONVERSATION_LIST_FACETS: TraceListFilterSpec[] = CONVERSATION_LIST_VIEW.columns
  .map((column) => column.filter)
  .filter((filter): filter is TraceListFilterSpec => filter !== undefined);
