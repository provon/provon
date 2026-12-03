import { describe, expect, it } from 'vitest';
import type { EvidenceLocation } from '@provon/observability/evidence/reference';
import { evidenceTraceHref } from './finding-evidence-links';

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

describe('evidenceTraceHref', () => {
  it('selects the evidence span through the span route segment', () => {
    expect(
      evidenceTraceHref('demo', {
        location: location({ traceId: 'trace-128', spanId: 'span-128-orchestrate' }),
      }),
    ).toBe('/projects/demo/traces/trace-128/spans/span-128-orchestrate');
  });

  it('keeps event and step anchors as search params next to the span', () => {
    expect(
      evidenceTraceHref('demo', {
        location: location({
          traceId: 'trace-1',
          spanId: 'span-1',
          eventId: 'event-9',
          stepIndex: 0,
        }),
      }),
    ).toBe('/projects/demo/traces/trace-1/spans/span-1?eventId=event-9&stepIndex=0');
  });

  it('links to the trace itself when the evidence has no span', () => {
    expect(
      evidenceTraceHref('demo', { location: location({ traceId: 'trace-1', stepIndex: 3 }) }),
    ).toBe('/projects/demo/traces/trace-1?stepIndex=3');
  });

  it('prefers an explicit evidence url', () => {
    expect(
      evidenceTraceHref('demo', {
        url: 'https://example.com/run/1',
        location: location({ traceId: 'trace-1', spanId: 'span-1' }),
      }),
    ).toBe('https://example.com/run/1');
  });

  it('returns null when the evidence is not located in a trace', () => {
    expect(evidenceTraceHref('demo', { location: location({}) })).toBeNull();
    expect(evidenceTraceHref('demo', {})).toBeNull();
  });
});
