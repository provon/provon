import { describe, expect, it } from 'vitest';
import { guardrailMatchFactsFromSpans } from './match-facts.js';

function span(events: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    trace_id: 'trace-1',
    span_id: 'span-1',
    events,
    ...overrides,
  } as never;
}

describe('guardrailMatchFactsFromSpans', () => {
  it('projects structured match events with action and location', () => {
    const facts = guardrailMatchFactsFromSpans([
      span([
        {
          name: 'provon.guard.match',
          time_ms: 1234,
          attributes: {
            'provon.guard.plugin.id': 'provon.guard.pii',
            'provon.guard.action': 'block',
            'provon.guard.direction': 'input',
            'provon.guard.category': 'email',
            'provon.guard.location.path': '/messages/0/content',
            'provon.guard.location.start': 12,
            'provon.guard.location.end': 40,
          },
        },
        { name: 'provon.guard.check', attributes: {} },
      ]),
    ]);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      traceId: 'trace-1',
      spanId: 'span-1',
      eventTimeMs: 1234,
      pluginId: 'provon.guard.pii',
      action: 'block',
      direction: 'input',
      category: 'email',
      locationPath: '/messages/0/content',
      locationStart: 12,
      locationEnd: 40,
    });
  });

  it('skips malformed events without a rule id or action', () => {
    const facts = guardrailMatchFactsFromSpans([
      span([
        { name: 'provon.guard.match', attributes: { 'provon.guard.action': 'block' } },
        {
          name: 'provon.guard.match',
          attributes: { 'provon.guard.plugin.id': 'provon.guard.pii' },
        },
        {
          name: 'provon.guard.match',
          attributes: {
            'provon.guard.plugin.id': 'provon.guard.pii',
            'provon.guard.action': 'audit',
          },
        },
      ]),
    ]);
    expect(facts).toHaveLength(1);
    expect(facts[0]?.action).toBe('audit');
  });
});
