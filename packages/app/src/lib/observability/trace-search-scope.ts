/**
 * Pure trace search-scope logic shared by the trace explorer console, the
 * Dashboard search widget, and the guardrail hit list.
 *
 * This module is intentionally free of Svelte/icon imports.
 * Presentational metadata (icons, labels, placeholders) lives in
 * `trace-search-scope-options.ts`.
 */
import type { TraceSearchType } from '@provon/observability/trace-summary/read-model';

/**
 * User-facing search scope. Every value except `all` narrows the query to a
 * single field; `all` fans out across every searchable dimension.
 */
export type TraceSearchMode =
  | 'trace-id'
  | 'span-id'
  | 'user-id'
  | 'conversation-id'
  | 'span-name'
  | 'operation-name'
  | 'input'
  | 'output'
  | 'all';

const TRACE_SEARCH_TYPES: Record<TraceSearchMode, TraceSearchType[]> = {
  'trace-id': ['trace-id'],
  'span-id': ['span-id'],
  'user-id': ['user-id'],
  'conversation-id': ['conversation-id'],
  'span-name': ['span-name'],
  'operation-name': ['operation-name'],
  input: ['input'],
  output: ['output'],
  all: [
    'trace-id',
    'span-id',
    'user-id',
    'conversation-id',
    'span-name',
    'operation-name',
    'content',
    'input',
    'output',
  ],
};

/** Map a UI scope to the wire-level `searchType` list sent to the trace API. */
export function traceSearchTypesForMode(mode: TraceSearchMode): TraceSearchType[] {
  return [...TRACE_SEARCH_TYPES[mode]];
}
