import { describe, expect, it } from 'vitest';
import type { EvidenceLocation } from '@provon/observability/evidence/reference';
import { evidenceSessionHref } from './finding-evidence-links';

function location(overrides: Partial<EvidenceLocation>): EvidenceLocation {
  return {
    conversationId: null,
    eventId: null,
    traceId: null,
    spanId: null,
    stepIndex: null,
    source: 'span',
    quotes: [],
    ...overrides,
  };
}

describe('evidenceSessionHref', () => {
  it('selects the evidence span through the session span route segment', () => {
    expect(
      evidenceSessionHref('demo', {
        location: location({
          conversationId: 'conv-128',
          traceId: 'trace-128',
          spanId: 'span-128-orchestrate',
        }),
      }),
    ).toBe('/projects/demo/sessions/conv-128/spans/span-128-orchestrate');
  });

  it('keeps event and step anchors as search params next to the span', () => {
    expect(
      evidenceSessionHref('demo', {
        location: location({
          conversationId: 'conv-1',
          traceId: 'trace-1',
          spanId: 'span-1',
          eventId: 'event-9',
          stepIndex: 0,
        }),
      }),
    ).toBe('/projects/demo/sessions/conv-1/spans/span-1?eventId=event-9&stepIndex=0');
  });

  it('links to the session itself and carries the trace hint for event/step anchors', () => {
    expect(
      evidenceSessionHref('demo', {
        location: location({ conversationId: 'conv-1', traceId: 'trace-1', stepIndex: 3 }),
      }),
    ).toBe('/projects/demo/sessions/conv-1?stepIndex=3&trace=trace-1');
  });

  it('falls back to the trace id when no conversation id is present', () => {
    expect(
      evidenceSessionHref('demo', {
        location: location({ traceId: 'trace-1', spanId: 'span-1' }),
      }),
    ).toBe('/projects/demo/sessions/trace-1/spans/span-1');
  });

  it('prefers an explicit evidence url', () => {
    expect(
      evidenceSessionHref('demo', {
        url: 'https://example.com/run/1',
        location: location({ conversationId: 'conv-1', traceId: 'trace-1', spanId: 'span-1' }),
      }),
    ).toBe('https://example.com/run/1');
  });

  it('returns null when the evidence is not located in a session', () => {
    expect(evidenceSessionHref('demo', { location: location({}) })).toBeNull();
    expect(evidenceSessionHref('demo', {})).toBeNull();
  });
});
