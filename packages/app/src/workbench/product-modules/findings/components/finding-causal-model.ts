import type { FindingObservationRole, FindingReviewHistoryEntry } from '@provon/diagnostics/types';
import type { BadgeVariant } from '$lib/components/ui/badge';
import type { FindingListItemWithWorkItem as Finding } from '@provon/diagnostics/findings/views';

/**
 * Presentation grouping derived from current observation-level causal edges.
 * Finding ids are the navigable endpoints; cluster fingerprints remain only the
 * repair-task deduplication identity.
 */
export interface CausalGrouping {
  ordered: Finding[];
  symptomsByRootId: Map<string, Finding[]>;
  rootIdBySymptomId: Map<string, string>;
  rootById: Map<string, Finding>;
}

/**
 * Place current root observations first and nest their current symptoms. A
 * symptom whose root is outside the loaded page remains visible as a standalone
 * row instead of being hidden.
 */
export function buildCausalGrouping(findings: readonly Finding[]): CausalGrouping {
  const findingById = new Map(findings.map((finding) => [finding.id, finding] as const));
  const rootById = new Map<string, Finding>();
  const symptomsByRootId = new Map<string, Finding[]>();
  const rootIdBySymptomId = new Map<string, string>();

  for (const finding of findings) {
    if (finding.observationRole === 'root') rootById.set(finding.id, finding);
  }

  for (const symptom of findings) {
    if (symptom.observationRole !== 'symptom') continue;
    const relation = findingRootRelation(symptom);
    const rootId = relation?.rootFindingId;
    if (!rootId || !rootById.has(rootId) || !findingById.has(rootId)) continue;
    rootIdBySymptomId.set(symptom.id, rootId);
    const bucket = symptomsByRootId.get(rootId);
    if (bucket) bucket.push(symptom);
    else symptomsByRootId.set(rootId, [symptom]);
  }

  const ordered: Finding[] = [];
  const emitted = new Set<string>();
  for (const finding of findings) {
    if (!rootById.has(finding.id)) continue;
    ordered.push(finding);
    emitted.add(finding.id);
    for (const symptom of symptomsByRootId.get(finding.id) ?? []) {
      ordered.push(symptom);
      emitted.add(symptom.id);
    }
  }
  for (const finding of findings) {
    if (!emitted.has(finding.id)) ordered.push(finding);
  }

  return { ordered, symptomsByRootId, rootIdBySymptomId, rootById };
}

export function isNestedSymptom(grouping: CausalGrouping, finding: Finding): boolean {
  return grouping.rootIdBySymptomId.has(finding.id);
}

export function nestedSymptomCount(grouping: CausalGrouping, root: Finding): number {
  return grouping.symptomsByRootId.get(root.id)?.length ?? 0;
}

export function findingRootRelation(finding: Finding) {
  return (finding.causalRelations ?? []).find((edge) => edge.symptomFindingId === finding.id);
}

export function findingSymptomRelations(finding: Finding) {
  return (finding.causalRelations ?? []).filter((edge) => edge.rootFindingId === finding.id);
}

export function findingObservationRoleBadge(
  role: FindingObservationRole | undefined,
): { label: string; variant: BadgeVariant } | null {
  switch (role) {
    case 'root':
      return { label: 'Root cause', variant: 'warning' };
    case 'symptom':
      return { label: 'Symptom', variant: 'secondary' };
    default:
      return null;
  }
}

export function sortReviewHistoryDesc(
  history: readonly FindingReviewHistoryEntry[],
): FindingReviewHistoryEntry[] {
  return [...history].sort((a, b) => b.reviewedAt - a.reviewedAt);
}

export function reviewStatusBadgeVariant(status: string): BadgeVariant {
  if (status === 'confirmed') return 'success';
  if (status === 'dismissed') return 'secondary';
  return 'outline';
}
