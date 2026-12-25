/**
 * Left-pane view selection for trace detail views (page and drawer).
 *
 * Both views answer the same question — Tree or Trajectory — from the same
 * three inputs, in this order:
 *
 *   1. a per-navigation request (the page reads `?view=`; the drawer receives
 *      `requestedView` from whatever opened it, e.g. the conversation ID cell);
 *   2. the persisted toggle preference;
 *   3. Trajectory.
 *
 * Trajectory is always available: a single trace that carries multiple model
 * calls is itself a multi-round stream, so there is no "conversation required"
 * gate to force the Tree view.
 */

export type TraceDetailViewMode = 'tree' | 'trajectory';

export const TRACE_DETAIL_VIEW_STORAGE_KEY = 'provon:session-detail:view';

export function isTraceDetailViewMode(value: unknown): value is TraceDetailViewMode {
  return value === 'tree' || value === 'trajectory';
}

export function readStoredTraceDetailViewMode(): TraceDetailViewMode {
  if (typeof localStorage === 'undefined') return 'trajectory';
  try {
    const stored = localStorage.getItem(TRACE_DETAIL_VIEW_STORAGE_KEY);
    return stored === 'tree' ? 'tree' : 'trajectory';
  } catch {
    return 'trajectory';
  }
}

/**
 * Persist the toggle preference. Only an explicit toggle should call this — a
 * one-off navigation request must not rewrite the user's preference.
 */
export function storeTraceDetailViewMode(view: TraceDetailViewMode): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(TRACE_DETAIL_VIEW_STORAGE_KEY, view);
  } catch {
    // Preference persistence is best-effort; the in-memory view still applies.
  }
}

export function resolveTraceDetailViewMode(options: {
  requested?: TraceDetailViewMode | null;
  stored?: TraceDetailViewMode;
}): TraceDetailViewMode {
  return options.requested ?? options.stored ?? 'trajectory';
}
