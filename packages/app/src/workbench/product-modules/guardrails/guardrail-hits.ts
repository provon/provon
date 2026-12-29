import type { ApiClient } from '$lib/api/client';
import type { GuardrailStats } from '@provon/observability/guardrails/query-service';
import { encodeCustomTimeRange } from '@provon/observability/time-range';
import type { TraceExplorerListFilters } from '$lib/observability/trace-explorer.svelte';

export const GUARDRAIL_HITS_RANGE = '7d';

/** One aggregation request for the complete time window; no trace-id enumeration. */
export function loadGuardrailHits(input: {
  client: ApiClient;
  range: string;
}): Promise<GuardrailStats> {
  return input.client.get<GuardrailStats>('/traces/guardrail-stats', {
    range: input.range,
  });
}

export function ruleHitsFilters(
  pluginId: string,
  range: GuardrailStats['range'],
): TraceExplorerListFilters {
  return {
    query: '',
    searchMode: 'all',
    dateRange: encodeCustomTimeRange(range.startMs, range.endMs),
    facetState: {},
    filterState: [
      { type: 'arrayOptions', column: 'guardrail_rules', operator: 'any of', value: [pluginId] },
    ],
    issue: 'guardrails',
  };
}
