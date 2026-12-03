/**
 * Pure trace search-scope logic shared by the Traces/Observability consoles,
 * the Dashboard search widget, and the observability page loader.
 *
 * This module is intentionally free of Svelte/icon imports so it can be pulled
 * into `+page.ts` without dragging UI components into the server bundle.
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

/** Normalized ordering, mirrored by the presentational option list. */
export const traceSearchModeValues: readonly TraceSearchMode[] = [
  'trace-id',
  'span-id',
  'user-id',
  'conversation-id',
  'span-name',
  'operation-name',
  'input',
  'output',
  'all',
];

const TRACE_SEARCH_MODES = new Set<string>(traceSearchModeValues);

export function isTraceSearchMode(value: string | null | undefined): value is TraceSearchMode {
  return value != null && TRACE_SEARCH_MODES.has(value);
}

/** The full set of dimensions searched when no narrower scope is selected. */
const ALL_TRACE_SEARCH_TYPES: TraceSearchType[] = [
  'trace-id',
  'span-id',
  'user-id',
  'conversation-id',
  'span-name',
  'operation-name',
  'content',
  'input',
  'output',
];

/** Map a UI scope to the wire-level `searchType` list sent to the trace API. */
export function traceSearchTypesForMode(mode: TraceSearchMode): TraceSearchType[] {
  switch (mode) {
    case 'trace-id':
      return ['trace-id'];
    case 'span-id':
      return ['span-id'];
    case 'user-id':
      return ['user-id'];
    case 'conversation-id':
      return ['conversation-id'];
    case 'span-name':
      return ['span-name'];
    case 'operation-name':
      return ['operation-name'];
    case 'input':
      return ['input'];
    case 'output':
      return ['output'];
    case 'all':
    default:
      return [...ALL_TRACE_SEARCH_TYPES];
  }
}
