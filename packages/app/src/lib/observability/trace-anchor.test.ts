import { describe, expect, it } from 'vitest';
import { findSpanByEventId, parseTraceAnchorParams } from './trace-anchor';

describe('findSpanByEventId', () => {
  const spans = [
    {
      trace_id: 'trace-a',
      span_id: 'span-1',
      attributes: { 'gen_ai.operation.name': 'chat', 'event.id': 'evt-known' },
    },
    {
      trace_id: 'trace-a',
      span_id: 'span-2',
      attributes: { 'custom.nested.event_id': 'evt-nested' },
      metadata: { unrelated: true },
    },
    {
      trace_id: 'trace-b',
      span_id: 'span-3',
      attributes: { event_id: '42' },
    },
  ];

  it('matches a known event-id attribute key', () => {
    expect(findSpanByEventId(spans, 'evt-known')).toEqual({
      traceId: 'trace-a',
      spanId: 'span-1',
    });
  });

  it('matches an attribute key that looks like an event id (suffix scan)', () => {
    expect(findSpanByEventId(spans, 'evt-nested')).toEqual({
      traceId: 'trace-a',
      spanId: 'span-2',
    });
  });

  it('coerces numeric attribute values to strings before comparing', () => {
    expect(findSpanByEventId(spans, '42')).toEqual({
      traceId: 'trace-b',
      spanId: 'span-3',
    });
  });

  it('returns null when no span carries the event id', () => {
    expect(findSpanByEventId(spans, 'evt-missing')).toBeNull();
  });

  it('returns null for an empty event id', () => {
    expect(findSpanByEventId(spans, '')).toBeNull();
  });

  it('tolerates spans without attribute bags', () => {
    expect(findSpanByEventId([{ trace_id: 't', span_id: 's' }], 'evt-x')).toBeNull();
  });
});

describe('parseTraceAnchorParams', () => {
  it('reads eventId and stepIndex from the query string', () => {
    const params = new URLSearchParams('eventId=evt-123&stepIndex=4');
    expect(parseTraceAnchorParams(params)).toEqual({ eventId: 'evt-123', stepIndex: 4 });
  });

  it('returns nulls when absent', () => {
    expect(parseTraceAnchorParams(new URLSearchParams('view=tree'))).toEqual({
      eventId: null,
      stepIndex: null,
    });
  });

  it('trims whitespace from eventId', () => {
    const params = new URLSearchParams('eventId=%20%20evt-x%20');
    expect(parseTraceAnchorParams(params).eventId).toBe('evt-x');
  });

  it('rejects negative or non-integer stepIndex', () => {
    expect(parseTraceAnchorParams(new URLSearchParams('stepIndex=-1'))).toEqual({
      eventId: null,
      stepIndex: null,
    });
    expect(parseTraceAnchorParams(new URLSearchParams('stepIndex=1.5'))).toEqual({
      eventId: null,
      stepIndex: null,
    });
  });

  it('treats an empty stepIndex as null', () => {
    expect(parseTraceAnchorParams(new URLSearchParams('stepIndex='))).toEqual({
      eventId: null,
      stepIndex: null,
    });
  });
});
