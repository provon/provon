import { SpanEventSchema, utf8ByteLength, type SpanEvent } from '@provon/telemetry-schema';

/** Missing persisted evidence is unknown, not an empty event list. */
export function readSpanEvents(value: unknown): SpanEvent[] {
  if (typeof value === 'string') {
    if (utf8ByteLength(value) > 16 * 1024 * 1024)
      throw new Error('Span event read exceeds byte budget');
    value = JSON.parse(value);
  }
  if (!Array.isArray(value)) throw new Error('Span events are unavailable or malformed');
  if (value.length > 10_000) throw new Error('Span event read exceeds event budget');
  return value.map((event) => SpanEventSchema.parse(event));
}

/** SQL gathers event facts from the exact same effective spans as its scalar rollup. */
export function readTraceEvents(value: unknown, spanCount: unknown): SpanEvent[] {
  if (Number(spanCount) > 10_000) throw new Error('Trace event read exceeds span budget');
  const lists: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(lists) || lists.length !== Number(spanCount)) {
    throw new Error('Trace event evidence does not cover every effective span');
  }
  const events: SpanEvent[] = [];
  let bytes = 0;
  for (const list of lists) {
    bytes += typeof list === 'string' ? utf8ByteLength(list) : utf8ByteLength(JSON.stringify(list));
    if (bytes > 16 * 1024 * 1024) throw new Error('Trace event read exceeds byte budget');
    events.push(...readSpanEvents(list));
    if (events.length > 10_000) throw new Error('Trace event read exceeds event budget');
  }
  return events;
}
