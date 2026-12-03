import type { ApiClient } from '$lib/api/client';
import type { GuardrailStats } from '@provon/observability/guardrails/query-service';
import { encodeCustomTimeRange } from '@provon/observability/time-range';
import { writeTraceQueryState } from '$lib/observability/trace-query-state';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import { guardrailPluginIds } from './guardrail-rules';

export const GUARDRAIL_HITS_RANGE = '7d';

/** One aggregation request for the complete time window; no trace-id enumeration. */
export function loadGuardrailHits(input: {
  client: ApiClient;
  range: string;
}): Promise<GuardrailStats> {
  return input.client.get<GuardrailStats>('/traces/guardrail-stats', {
    range: input.range,
    pluginId: Object.values(guardrailPluginIds).join(','),
  });
}

export function ruleHitsHref(
  projectSlug: string,
  pluginId: string,
  range: GuardrailStats['range'],
): string {
  const search = new URLSearchParams();
  writeTraceQueryState(search, {
    query: '',
    searchMode: 'all',
    dateRange: encodeCustomTimeRange(range.startMs, range.endMs),
    facetState: {},
    filterState: [
      { type: 'arrayOptions', column: 'guardrail_rules', operator: 'any of', value: [pluginId] },
    ],
  });
  search.set('issue', 'guardrails');
  return workspaceProjectRoutes.traces(projectSlug, { search });
}
