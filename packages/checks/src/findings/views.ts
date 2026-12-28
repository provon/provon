import { builtinCheck } from '@provon/checks/detectors/catalog';
import type { FindingStage } from '@provon/checks/taxonomy/finding-types';
import type { Finding, FindingListItem } from '@provon/checks/findings/finding';
import type { FindingConversationOccurrence } from '@provon/checks/findings/occurrences';
import type { FindingStore } from '@provon/checks/findings/store';
import type { FindingWorkItemSyncOutcome } from '@provon/checks/work-items';
import type { FindingHandoff, FindingWorkItem } from '@provon/checks/work-items';
import type {
  FindingObservationRelation,
  FindingObservationRole,
  FindingReviewHistoryEntry,
} from '@provon/checks/types';

export interface FindingListItemView {
  id: string;
  clusterFingerprint: string;
  fingerprintVersion: string;
  reviewStatus: FindingListItem['reviewStatus'];
  dismissalReason: FindingListItem['dismissalReason'];
  resolutionStatus: FindingListItem['resolutionStatus'];
  severity: FindingListItem['severity'];
  observationRole: FindingObservationRole;
  causalRelations: FindingObservationRelation[];
  checkScore: number;
  checkConfidence: number;
  title: string;
  summary: string | null;
  rootCauseSummary: string | null;
  suggestedFix: string | null;
  categoryKey: string;
  stage: FindingStage;
  categoryLabel: string;
  admissionSource: 'deterministic' | 'model';
  firstSeenAt: number;
  lastSeenAt: number;
  conversationOccurrences: FindingConversationOccurrence[];
  analysisRevision: string;
  createdAt: number;
  updatedAt: number;
  reviewedAt: number | null;
  resolvedAt: number | null;
  regressedAt: number | null;
}

export interface FindingListItemWithWorkItem extends FindingListItemView {
  handoff: FindingHandoff | null;
  workItem: FindingWorkItem | null;
}

export interface FindingView {
  id: string;
  clusterFingerprint: string;
  fingerprintVersion: string;
  reviewStatus: Finding['reviewStatus'];
  dismissalReason: Finding['dismissalReason'];
  resolutionStatus: Finding['resolutionStatus'];
  severity: Finding['severity'];
  observationRole: FindingObservationRole;
  causalRelations: FindingObservationRelation[];
  reviewHistory: FindingReviewHistoryEntry[];
  checkScore: number;
  checkConfidence: number;
  title: string;
  summary: string | null;
  rootCauseSummary: string | null;
  suggestedFix: string | null;
  metadata: Record<string, unknown>;
  categoryKey: string;
  stage: FindingStage;
  categoryLabel: string;
  admissionSource: 'deterministic' | 'model';
  firstSeenAt: number;
  lastSeenAt: number;
  conversationOccurrences: FindingConversationOccurrence[];
  checkAnchor: Finding['checkAnchor'];
  evidence: Finding['evidenceRefs'];
  evidenceWindow: Finding['evidenceWindow'];
  analysisRevision: string;
  evidenceSnapshotRevision: string | null;
  evidenceThroughMs: number;
  createdAt: number;
  updatedAt: number;
  reviewedAt: number | null;
  resolvedAt: number | null;
  regressedAt: number | null;
}

export interface FindingWithWorkItem extends FindingView {
  handoff: FindingHandoff | null;
  workItem: FindingWorkItem | null;
}

export interface FindingWorkItemSyncResponse {
  outcome: FindingWorkItemSyncOutcome;
  finding: FindingWithWorkItem;
}

export function toFindingListItemView(finding: FindingListItem): FindingListItemView {
  return {
    id: finding.id,
    clusterFingerprint: finding.clusterFingerprint,
    fingerprintVersion: finding.fingerprintVersion,
    reviewStatus: finding.reviewStatus,
    dismissalReason: finding.dismissalReason,
    resolutionStatus: finding.resolutionStatus,
    severity: finding.severity,
    observationRole: 'independent',
    causalRelations: [],
    checkScore: finding.score,
    checkConfidence: finding.confidence,
    title: finding.title,
    summary: finding.summary,
    rootCauseSummary: finding.rootCauseSummary,
    suggestedFix: finding.suggestedFix,
    categoryKey: finding.categoryKey,
    stage: builtinCheck(finding.categoryKey).stage,
    categoryLabel: builtinCheck(finding.categoryKey).label,
    admissionSource: finding.admissionSource,
    firstSeenAt: finding.firstSeenAt,
    lastSeenAt: finding.lastSeenAt,
    conversationOccurrences: finding.conversationOccurrences,
    analysisRevision: finding.analysisRevision,
    createdAt: finding.createdAt,
    updatedAt: finding.updatedAt,
    reviewedAt: finding.reviewedAt,
    resolvedAt: finding.resolvedAt,
    regressedAt: finding.regressedAt,
  };
}

export function toFindingView(finding: Finding): FindingView {
  return {
    id: finding.id,
    clusterFingerprint: finding.clusterFingerprint,
    fingerprintVersion: finding.fingerprintVersion,
    reviewStatus: finding.reviewStatus,
    dismissalReason: finding.dismissalReason,
    resolutionStatus: finding.resolutionStatus,
    severity: finding.severity,
    observationRole: 'independent',
    causalRelations: [],
    reviewHistory: [],
    checkScore: finding.score,
    checkConfidence: finding.confidence,
    title: finding.title,
    summary: finding.summary,
    rootCauseSummary: finding.rootCauseSummary,
    suggestedFix: finding.suggestedFix,
    metadata: finding.metadata,
    categoryKey: finding.categoryKey,
    stage: builtinCheck(finding.categoryKey).stage,
    categoryLabel: builtinCheck(finding.categoryKey).label,
    admissionSource: finding.admissionSource,
    firstSeenAt: finding.firstSeenAt,
    lastSeenAt: finding.lastSeenAt,
    conversationOccurrences: finding.conversationOccurrences,
    checkAnchor: finding.checkAnchor,
    evidence: finding.evidenceRefs,
    evidenceWindow: finding.evidenceWindow,
    analysisRevision: finding.analysisRevision,
    evidenceSnapshotRevision: finding.evidenceSnapshotRevision,
    evidenceThroughMs: finding.evidenceThroughMs,
    createdAt: finding.createdAt,
    updatedAt: finding.updatedAt,
    reviewedAt: finding.reviewedAt,
    resolvedAt: finding.resolvedAt,
    regressedAt: finding.regressedAt,
  };
}

export function attachListRepairState(
  findings: FindingListItem[],
  handoffs: FindingHandoff[],
  workItems: FindingWorkItem[],
): FindingListItemWithWorkItem[] {
  const handoffsByFindingId = new Map(handoffs.map((handoff) => [handoff.findingId, handoff]));
  const workItemsByFindingId = new Map(workItems.map((workItem) => [workItem.findingId, workItem]));
  return findings.map((finding) => ({
    ...toFindingListItemView(finding),
    handoff: handoffsByFindingId.get(finding.id) ?? null,
    workItem: workItemsByFindingId.get(finding.id) ?? null,
  }));
}

export function attachRepairState(
  findings: Finding[],
  handoffs: FindingHandoff[],
  workItems: FindingWorkItem[],
): FindingWithWorkItem[] {
  const handoffsByFindingId = new Map(handoffs.map((handoff) => [handoff.findingId, handoff]));
  const workItemsByFindingId = new Map(workItems.map((workItem) => [workItem.findingId, workItem]));
  return findings.map((finding) => ({
    ...toFindingView(finding),
    handoff: handoffsByFindingId.get(finding.id) ?? null,
    workItem: workItemsByFindingId.get(finding.id) ?? null,
  }));
}

/** Apply current observation relations to API views and derive their display role. */
export function attachCausalRelations<T extends FindingListItemView | FindingView>(
  views: readonly T[],
  relations: readonly FindingObservationRelation[],
): T[] {
  const relationsByFindingId = new Map<string, FindingObservationRelation[]>();
  for (const relation of relations) {
    for (const findingId of [relation.rootFindingId, relation.symptomFindingId]) {
      const bucket = relationsByFindingId.get(findingId);
      if (bucket) bucket.push(relation);
      else relationsByFindingId.set(findingId, [relation]);
    }
  }
  return views.map((view) => {
    const causalRelations = (relationsByFindingId.get(view.id) ?? []).filter(
      (relation) => relation.analysisRevision === view.analysisRevision,
    );
    return {
      ...view,
      observationRole: findingObservationRole(view.id, causalRelations),
      causalRelations,
    };
  });
}

function findingObservationRole(
  findingId: string,
  relations: readonly FindingObservationRelation[],
): FindingObservationRole {
  if (relations.some((relation) => relation.rootFindingId === findingId)) return 'root';
  if (relations.some((relation) => relation.symptomFindingId === findingId)) return 'symptom';
  return 'independent';
}

/**
 * Enrich a FindingView with current causal relations and review history.
 * Used by the single-finding GET and PATCH endpoints.
 */
export async function enrichWithCausalAndHistory<T extends FindingView>(
  findingStore: FindingStore,
  projectId: string,
  view: T,
): Promise<T> {
  const [causalRelations, reviewHistory] = await Promise.all([
    findingStore.listCurrentCausalRelations(projectId, [view.id]),
    findingStore.getReviewHistory(projectId, view.id),
  ]);
  const [enriched] = attachCausalRelations([{ ...view, reviewHistory }], causalRelations);
  return enriched!;
}
