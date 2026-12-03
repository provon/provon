import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from '$lib/api/client';
import { loadGuardrailHits, ruleHitsHref } from './guardrail-hits';
import { readTraceQueryState } from '$lib/observability/trace-query-state';

describe('guardrail hit navigation', () => {
  it('uses one aggregation request without listing traces or reading spans', async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ range: { startMs: 100, endMs: 200 }, rules: [] })),
    );
    await loadGuardrailHits({
      client: new ApiClient({ fetch, baseUrl: 'http://example.test/v1' }).withProject('p'),
      range: '7d',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]?.[0])).toContain('/traces/guardrail-stats?');
  });
  it('carries only predicate and fixed time bounds', () => {
    const href = ruleHitsHref('demo', 'provon.guard.max-completion-tokens', {
      startMs: 100,
      endMs: 200,
    });
    const url = new URL(href, 'http://example.test');
    expect(url.searchParams.has('traceIds')).toBe(false);
    expect(url.searchParams.has('range')).toBe(false);
    expect(url.searchParams.has('guardrail')).toBe(false);
    expect(url.searchParams.get('issue')).toBe('guardrails');
    expect(readTraceQueryState(url.searchParams)).toMatchObject({
      filterState: [
        {
          type: 'arrayOptions',
          column: 'guardrail_rules',
          operator: 'any of',
          value: ['provon.guard.max-completion-tokens'],
        },
      ],
      dateRange: '100-200',
    });
  });
});
