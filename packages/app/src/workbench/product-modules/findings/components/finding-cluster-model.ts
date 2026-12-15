import type { FindingSeverity } from '@provon/diagnostics/types';
import type { FindingListItemWithWorkItem as Finding } from '@provon/diagnostics/findings/views';

/**
 * A cluster of findings that share a `clusterFingerprint`. The list page folds
 * multi-member clusters into a single row; single-member clusters render as
 * ordinary finding rows.
 */
export interface FindingClusterGroup {
  fingerprint: string;
  findings: Finding[];
  /** Title of the first member, used for the collapsed row. */
  title: string;
  /** Worst severity across the cluster. */
  severity: FindingSeverity;
  minConfidence: number;
  maxConfidence: number;
  firstSeenAt: number;
  lastSeenAt: number;
  /** Distinct conversations affected across all members. */
  impact: number;
}

const SEVERITY_ORDER: Record<FindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/**
 * Group findings by `clusterFingerprint`, preserving the order in which each
 * fingerprint first appears in the list (the server already sorts). Purely
 * a view-model concern: the API still returns flat findings.
 */
export function buildFindingClusterGroups(findings: readonly Finding[]): FindingClusterGroup[] {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    const fingerprint = finding.clusterFingerprint ?? finding.id;
    const bucket = groups.get(fingerprint);
    if (bucket) bucket.push(finding);
    else groups.set(fingerprint, [finding]);
  }

  const result: FindingClusterGroup[] = [];
  for (const [fingerprint, members] of groups) {
    const first = members[0]!;
    let worst = first.severity;
    let minConfidence = first.diagnosticConfidence;
    let maxConfidence = first.diagnosticConfidence;
    let firstSeenAt = first.firstSeenAt;
    let lastSeenAt = first.lastSeenAt;
    const seenConversations = new Set<string>();
    let impact = 0;

    for (const member of members) {
      if (SEVERITY_ORDER[member.severity] < SEVERITY_ORDER[worst]) worst = member.severity;
      minConfidence = Math.min(minConfidence, member.diagnosticConfidence);
      maxConfidence = Math.max(maxConfidence, member.diagnosticConfidence);
      firstSeenAt = Math.min(firstSeenAt, member.firstSeenAt);
      lastSeenAt = Math.max(lastSeenAt, member.lastSeenAt);
      for (const occurrence of member.conversationOccurrences ?? []) {
        if (!seenConversations.has(occurrence.conversationId)) {
          seenConversations.add(occurrence.conversationId);
          impact++;
        }
      }
    }

    result.push({
      fingerprint,
      findings: members,
      title: first.title || 'Untitled finding',
      severity: worst,
      minConfidence,
      maxConfidence,
      firstSeenAt,
      lastSeenAt,
      impact,
    });
  }
  return result;
}

/** Allowed confidence thresholds for the list filter. */
export const CONFIDENCE_THRESHOLDS = [0.3, 0.5, 0.7, 0.9] as const;

export type ConfidenceThreshold = (typeof CONFIDENCE_THRESHOLDS)[number];

/** Parse a `minConfidence` URL parameter; returns null when absent/invalid. */
export function parseMinConfidence(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return (CONFIDENCE_THRESHOLDS as readonly number[]).includes(parsed) ? parsed : null;
}

export function formatConfidence(value: number): string {
  return `${Math.round(value * 100)}%`;
}
