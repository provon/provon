import { describe, expect, it } from 'vitest';
import { traceMatchesIssue } from './issue-filter.js';
import type { TraceSummary } from './read-model.js';

const trace = (patch: Partial<TraceSummary> = {}) =>
  ({
    root_span_name: 'task',
    input_preview: null,
    output_preview: null,
    trace_id: 'trace',
    environments: [],
    types: [],
    models: [],
    providers: [],
    agents: [],
    workflows: [],
    guardrail_hits: {},
    status: 'OK',
    error_span_count: 0,
    ...patch,
  }) as TraceSummary;

describe('trace issue filter', () => {
  it('matches errors by status or failed spans', () => {
    expect(traceMatchesIssue(trace({ error_span_count: 1 }), 'errors')).toBe(true);
    expect(traceMatchesIssue(trace({ status: 'ERROR' }), 'errors')).toBe(true);
    expect(traceMatchesIssue(trace(), 'errors')).toBe(false);
  });
  it('matches only actual guardrail evidence, never text heuristics', () => {
    expect(traceMatchesIssue(trace({ input_preview: 'Policy block' }), 'guardrails')).toBe(false);
    expect(traceMatchesIssue(trace({ workflows: ['provon.guard'] }), 'guardrails')).toBe(false);
    expect(traceMatchesIssue(trace({ output_preview: 'blocked' }), 'guardrails')).toBe(false);
    expect(
      traceMatchesIssue(trace({ guardrail_hits: { 'provon.guard.pii': 2 } }), 'guardrails'),
    ).toBe(true);
    expect(traceMatchesIssue(trace(), 'guardrails')).toBe(false);
  });
});
