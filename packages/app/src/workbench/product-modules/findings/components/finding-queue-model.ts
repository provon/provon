import type { FindingListItemWithWorkItem as Finding } from '@provon/diagnostics/findings/views';
import type { FindingFilterCounts, FindingQueue } from '@provon/diagnostics/findings/store';

/**
 * Simplified user-facing finding views. The detailed review lifecycle
 * (needs_review / action_needed / in_repair / verify) is collapsed into
 * "Active" — users care first about "what needs my attention", not the
 * internal workflow stage. Resolved and Ignored remain as terminal buckets.
 */
export type FindingQueueView = 'all' | FindingQueue;

export type FindingQueueCardTone = 'neutral' | 'muted' | 'warning' | 'info' | 'success';

export interface FindingQueueCard {
  id: FindingQueueView;
  shortLabel: string;
  metric: string;
  count: number;
  tone: FindingQueueCardTone;
}

interface FindingQueueDefinition {
  id: FindingQueueView;
  shortLabel: string;
  metric: string;
  tone: FindingQueueCardTone;
}

export const FINDING_QUEUE_VIEWS: readonly FindingQueueView[] = [
  'all',
  'active',
  'resolved',
  'ignored',
];

const FINDING_QUEUE_DEFINITIONS: readonly FindingQueueDefinition[] = [
  {
    id: 'all',
    shortLabel: 'All',
    metric: 'findings',
    tone: 'neutral',
  },
  {
    id: 'active',
    shortLabel: 'Active',
    metric: 'Needs attention',
    tone: 'warning',
  },
  {
    id: 'resolved',
    shortLabel: 'Resolved',
    metric: 'Verified fixed',
    tone: 'success',
  },
  {
    id: 'ignored',
    shortLabel: 'Ignored',
    metric: 'Dismissed',
    tone: 'muted',
  },
];

/**
 * Coarse user-facing bucket. The detailed lifecycle stage is still available
 * via `getFindingLifecycleStage` for the Status column and detail view.
 */
export function getFindingQueue(finding: Finding): FindingQueue {
  if (finding.reviewStatus === 'dismissed') return 'ignored';
  if (finding.resolutionStatus === 'resolved') return 'resolved';
  return 'active';
}

/** Detailed lifecycle stage used for the Status column and tooltips. */
export type FindingLifecycleStage =
  | 'needs_review'
  | 'action_needed'
  | 'in_repair'
  | 'verify'
  | 'resolved'
  | 'dismissed';

export function getFindingLifecycleStage(finding: Finding): FindingLifecycleStage {
  if (finding.reviewStatus === 'dismissed') return 'dismissed';
  if (finding.resolutionStatus === 'resolved') return 'resolved';
  if (finding.resolutionStatus === 'awaiting_verification' || finding.workItem?.status === 'done') {
    return 'verify';
  }
  if (finding.workItem) return 'in_repair';
  if (finding.reviewStatus === 'confirmed') return 'action_needed';
  return 'needs_review';
}

export function buildFindingQueueCards(counts: FindingFilterCounts): FindingQueueCard[] {
  return FINDING_QUEUE_DEFINITIONS.map((definition) => ({
    id: definition.id,
    shortLabel: definition.shortLabel,
    metric:
      definition.id === 'all' ? `${counts.byQueue.all} ${definition.metric}` : definition.metric,
    count: counts.byQueue[definition.id],
    tone: definition.tone,
  }));
}

export function normalizeFindingQueueView(
  value: string | null | undefined,
  fallback: FindingQueueView = 'all',
): FindingQueueView {
  return FINDING_QUEUE_VIEWS.includes(value as FindingQueueView)
    ? (value as FindingQueueView)
    : fallback;
}
