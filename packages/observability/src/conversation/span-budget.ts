import type { SpanBudget } from '../trace/store.js';

/**
 * Span budgets for the conversation read models.
 *
 * A conversation window is bounded by trace count, not by size, and span size
 * varies enormously: a GenAI span carrying full input and output messages
 * measured ~17 KB, while an ordinary tool span measured ~0.3 KB — a 58x spread.
 * Without a cap the detail view reads whatever the window happens to hold
 * (over 200 MB for one request in measurement) and only discovers it was too
 * large after parsing and projecting all of it.
 *
 * The caps below are sized against the worst case rather than the average, so
 * that a conversation of nothing but long chat turns still lands in the low
 * tens of MB. They sit well above what real conversations need — the detail
 * response itself is capped at 1 MB, which a few hundred heavy spans already
 * exceed — so truncation is a backstop against pathological windows, not a
 * limit ordinary use runs into.
 */

/**
 * Detail view: Tree forest plus the anchor-centered trajectory page, both
 * projected from the same hydrated spans.
 */
export const TRACE_DETAIL_SPAN_BUDGET: SpanBudget = { maxSpans: 1_500 };

/** One paginated trajectory page. */
export const TRAJECTORY_PAGE_SPAN_BUDGET: SpanBudget = { maxSpans: 1_500 };

/**
 * Conversation trace list. Reads full payloads rather than the outline tier,
 * so it carries the heaviest per-span cost and takes the tightest cap.
 */
export const CONVERSATION_TRACE_PAGE_SPAN_BUDGET: SpanBudget = { maxSpans: 1_000 };

/** Tree-only span forest for a whole conversation. */
export const CONVERSATION_SPAN_FOREST_BUDGET: SpanBudget = { maxSpans: 1_500 };
