import { ApiClient } from '$lib/api/client';
import { getRulesDocument } from '$lib/api/rules';
import {
  getFindingFilterCounts,
  getFindingStats,
  listFindings,
  type ListFindingsParams,
} from '$lib/api/diagnostics';
import {
  defaultTimeRange,
  normalizeTimeRangeValue,
  resolveTimeRange,
} from '@provon/observability/time-range';
import {
  FINDING_QUEUES,
  FINDING_TRACKERS,
  type FindingQueue,
  type FindingTracker,
} from '@provon/diagnostics/findings/store';
import { FINDING_SEVERITIES, type FindingSeverity } from '@provon/diagnostics/types';
import { FINDING_STAGES, type FindingStage } from '@provon/diagnostics/taxonomy/finding-types';
import type { Load } from '@sveltejs/kit';
import { parseMinConfidence } from '../../../../components/finding-cluster-model';

const FINDING_QUEUE_VALUES = new Set<FindingQueue>(FINDING_QUEUES);
const FINDING_SEVERITY_VALUES = new Set<FindingSeverity>(FINDING_SEVERITIES);
const FINDING_STAGE_VALUES = new Set<FindingStage>(FINDING_STAGES);
const FINDING_TRACKER_VALUES = new Set<FindingTracker>(FINDING_TRACKERS);

export const load = (async ({ parent, depends, fetch, url }) => {
  depends('provon:diagnostics');

  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const dateRange = normalizeTimeRangeValue(url.searchParams.get('range'), defaultTimeRange);
  const queue = normalizeQueue(url.searchParams.get('queue'));
  const searchText = url.searchParams.get('search')?.trim() ?? '';
  const severities = parseFilterValues(url.searchParams.get('severity'), FINDING_SEVERITY_VALUES);
  const stages = parseFilterValues(url.searchParams.get('stage'), FINDING_STAGE_VALUES);
  const trackers = parseFilterValues(url.searchParams.get('tracker'), FINDING_TRACKER_VALUES);
  const minConfidence = parseMinConfidence(url.searchParams.get('minConfidence'));
  const { startMs, endMs } = resolveTimeRange(dateRange);
  const sharedFilters: Omit<ListFindingsParams, 'limit' | 'cursor'> = {
    ...(queue === 'all' ? {} : { queue }),
    lastSeenAfter: startMs,
    lastSeenBefore: endMs,
    ...(searchText ? { searchText } : {}),
    ...(severities.length ? { severity: severities } : {}),
    ...(stages.length ? { stage: stages } : {}),
    ...(trackers.length ? { tracker: trackers } : {}),
    ...(minConfidence !== null ? { minConfidence } : {}),
  };

  const [findingsResult, countsResult, statsResult, controlsResult] = await Promise.all([
    listFindings(client, {
      ...sharedFilters,
      limit: 50,
    })
      .then((page) => ({ page, error: null }))
      .catch((cause: unknown) => ({
        page: null,
        error: cause instanceof Error ? cause.message : 'Failed to load findings.',
      })),
    getFindingFilterCounts(client, sharedFilters)
      .then((counts) => ({ counts, error: null }))
      .catch((cause: unknown) => ({
        counts: null,
        error: cause instanceof Error ? cause.message : 'Failed to load finding counts.',
      })),
    getFindingStats(client, {
      range: dateRange,
      ...(queue === 'all' ? {} : { queue }),
      severity: severities,
      stage: stages,
      tracker: trackers,
      searchText: searchText || undefined,
      ...(minConfidence !== null ? { minConfidence } : {}),
      lastSeenAfter: startMs,
      lastSeenBefore: endMs,
    })
      .then((stats) => ({ stats, error: null }))
      .catch((cause: unknown) => ({
        stats: null,
        error: cause instanceof Error ? cause.message : 'Failed to load finding statistics.',
      })),
    getRulesDocument(client)
      .then((document) => ({ rules: document.diagnosis.rules, error: null }))
      .catch((cause: unknown) => ({
        rules: [],
        error: cause instanceof Error ? cause.message : 'Failed to load diagnostic controls.',
      })),
  ]);

  return {
    projectId,
    projectSlug,
    findings: findingsResult.page?.findings ?? [],
    nextFindingsCursor: findingsResult.page?.pagination.nextCursor ?? null,
    findingsError: findingsResult.error,
    initialDateRange: dateRange,
    initialQueue: queue,
    initialSearchText: searchText,
    initialSeverities: severities,
    initialStages: stages,
    initialTrackers: trackers,
    initialMinConfidence: minConfidence,
    initialFindingFilterCounts: countsResult.counts,
    initialFindingFilterCountsError: countsResult.error,
    initialFindingStats: statsResult.stats,
    initialFindingStatsError: statsResult.error,
    initialDiagnosticRules: controlsResult.rules,
    initialDiagnosticControlsError: controlsResult.error,
    scrollMode: 'contained' as const,
  };
}) satisfies Load<Record<string, string>>;

function normalizeQueue(value: string | null): FindingQueue | 'all' {
  if (value === 'all') return 'all';
  return value && FINDING_QUEUE_VALUES.has(value as FindingQueue)
    ? (value as FindingQueue)
    : 'active';
}

function parseFilterValues<T extends string>(value: string | null, allowed: ReadonlySet<T>): T[] {
  if (!value) return [];
  return [...new Set(value.split(',').filter((item): item is T => allowed.has(item as T)))];
}
