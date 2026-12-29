import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from '$lib/api/client';
import { loadGuardrailHits, ruleHitsFilters } from './guardrail-hits';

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
    const filters = ruleHitsFilters('provon.guard.max-completion-tokens', {
      startMs: 100,
      endMs: 200,
    });
    expect(filters).toMatchObject({
      query: '',
      searchMode: 'all',
      dateRange: '100-200',
      facetState: {},
      issue: 'guardrails',
      filterState: [
        {
          type: 'arrayOptions',
          column: 'guardrail_rules',
          operator: 'any of',
          value: ['provon.guard.max-completion-tokens'],
        },
      ],
    });
  });
});
