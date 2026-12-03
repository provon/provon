/**
 * Deep-link anchor resolution for the trace detail view.
 *
 * The trace page accepts three orthogonal anchor hints through the URL:
 *
 *   - `spanId` (route param, existing): the exact span to select;
 *   - `eventId`  (search param): resolve the span whose telemetry attributes
 *     carry this logical event id;
 *   - `stepIndex`(search param): zero-based index into the flattened
 *     conversation trajectory to scroll to.
 *
 * These helpers are pure so the URL parsing and the attribute scan are
 * unit-testable without a component or a network.
 */

/** Minimal span shape needed to resolve an event anchor. Mirches the relevant
 *  subset of `OTelSpan` (identity + free-form attribute bag). */
export interface AnchorCandidateSpan {
  trace_id: string;
  span_id: string;
  attributes?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
}

export interface SpanAnchorMatch {
  traceId: string;
  spanId: string;
}

/**
 * Attribute keys known to carry a logical event identifier across instrumented
 * agents. The list is intentionally permissive: the scanner also falls back to
 * matching any attribute whose key ends in `event.id` / `event_id`.
 */
const EVENT_ID_ATTRIBUTE_KEYS = [
  'event.id',
  'event_id',
  'eventId',
  'session.event_id',
  'session.eventId',
  'user_event.id',
  'gen_ai.event.id',
  'gen_ai.event.event_id',
  'diagnostics.event_id',
  'app.event.id',
] as const;

function attributeMatchesEventId(key: string, value: unknown, eventId: string): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return value === eventId;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value) === eventId;
  return false;
}

function keyLooksLikeEventId(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    lower === 'event.id' ||
    lower === 'event_id' ||
    lower === 'eventid' ||
    lower.endsWith('.event.id') ||
    lower.endsWith('.event_id') ||
    lower.endsWith('_event_id')
  );
}

/**
 * Find the first span whose attributes or metadata bag carries `eventId`.
 *
 * Equality is exact against known event-id attribute keys first, then a scan
 * of every attribute whose key looks like an event id. Returns `null` when no
 * span matches so callers can degrade gracefully (no highlight + notice).
 */
export function findSpanByEventId(
  spans: readonly AnchorCandidateSpan[],
  eventId: string,
): SpanAnchorMatch | null {
  if (!eventId) return null;

  // First pass: known keys (cheap, deterministic).
  for (const span of spans) {
    for (const key of EVENT_ID_ATTRIBUTE_KEYS) {
      if (
        (span.attributes && attributeMatchesEventId(key, span.attributes[key], eventId)) ||
        (span.metadata && attributeMatchesEventId(key, span.metadata[key], eventId))
      ) {
        return { traceId: span.trace_id, spanId: span.span_id };
      }
    }
  }

  // Second pass: any attribute key that looks like an event id.
  for (const span of spans) {
    for (const bag of [span.attributes, span.metadata] as Array<
      Record<string, unknown> | null | undefined
    >) {
      if (!bag) continue;
      for (const [key, value] of Object.entries(bag)) {
        if (keyLooksLikeEventId(key) && attributeMatchesEventId(key, value, eventId)) {
          return { traceId: span.trace_id, spanId: span.span_id };
        }
      }
    }
  }

  return null;
}

export interface TraceAnchorParams {
  /** Logical event id to resolve to a span; null when absent. */
  eventId: string | null;
  /** Zero-based trajectory step index to scroll to; null when absent/invalid. */
  stepIndex: number | null;
}

/**
 * Parse the trace-detail search params (`?eventId=...&stepIndex=N`).
 *
 * Route-level `spanId` is handled separately by the SvelteKit route param;
 * this only covers the query-string anchors added by deep links.
 */
export function parseTraceAnchorParams(searchParams: URLSearchParams): TraceAnchorParams {
  const eventId = searchParams.get('eventId')?.trim() || null;
  const rawStepIndex = searchParams.get('stepIndex');
  let stepIndex: number | null = null;
  if (rawStepIndex !== null && rawStepIndex !== '') {
    const parsed = Number(rawStepIndex);
    if (Number.isSafeInteger(parsed) && parsed >= 0) stepIndex = parsed;
  }
  return { eventId, stepIndex };
}
