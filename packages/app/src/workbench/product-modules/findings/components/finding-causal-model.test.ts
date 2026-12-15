import { describe, expect, it } from 'vitest';
import type { FindingWithWorkItem } from '@provon/diagnostics/findings/views';
import type { FindingObservationRelation } from '@provon/diagnostics/types';
import {
  buildCausalGrouping,
  findingObservationRoleBadge,
  findingRootRelation,
  findingSymptomRelations,
  isNestedSymptom,
  nestedSymptomCount,
  sortReviewHistoryDesc,
} from './finding-causal-model';

function relation(
  rootFindingId: string,
  symptomFindingId: string,
  confidence = 0.8,
): FindingObservationRelation {
  return {
    conversationId: 'conversation-1',
    analysisRevision: 'analysis-1',
    rootFindingId,
    symptomFindingId,
    rootObservationFingerprint: `observation-${rootFindingId}`,
    symptomObservationFingerprint: `observation-${symptomFindingId}`,
    confidence,
  };
}

function finding(overrides: Partial<FindingWithWorkItem> = {}): FindingWithWorkItem {
  return {
    id: 'finding-1',
    clusterFingerprint: 'cluster-1',
    fingerprintVersion: 'finding-cluster-v1',
    reviewStatus: 'unreviewed',
    dismissalReason: null,
    resolutionStatus: 'unresolved',
    severity: 'high',
    observationRole: 'independent',
    causalRelations: [],
    reviewHistory: [],
    diagnosticScore: 0.9,
    diagnosticConfidence: 0.8,
    title: 'Finding title',
    summary: null,
    rootCauseSummary: null,
    suggestedFix: null,
    metadata: {},
    categoryKey: 'runtime_error',
    admissionSource: 'deterministic',
    firstSeenAt: 100,
    lastSeenAt: 200,
    conversationOccurrences: [],
    diagnosticAnchor: null,
    evidence: [],
    evidenceWindow: { startMs: 100, endMs: 200 },
    analysisRevision: 'analysis-1',
    evidenceSnapshotRevision: null,
    evidenceThroughMs: 200,
    createdAt: 100,
    updatedAt: 200,
    reviewedAt: null,
    resolvedAt: null,
    regressedAt: null,
    workItem: null,
    ...overrides,
  };
}

describe('buildCausalGrouping', () => {
  it('places roots first and nests matching symptoms directly after their root', () => {
    const root = finding({ id: 'root', observationRole: 'root' });
    const symptom = finding({
      id: 'symptom',
      observationRole: 'symptom',
      causalRelations: [relation('root', 'symptom')],
    });
    const independent = finding({ id: 'independent' });

    const grouping = buildCausalGrouping([independent, root, symptom]);

    expect(grouping.ordered.map((item) => item.id)).toEqual(['root', 'symptom', 'independent']);
    expect(isNestedSymptom(grouping, symptom)).toBe(true);
    expect(nestedSymptomCount(grouping, root)).toBe(1);
  });

  it('groups the cross-agent root above its plan-step symptom', () => {
    const crossAgent = finding({
      id: 'cross-agent',
      observationRole: 'root',
      title: 'Subagent returned incomplete information',
    });
    const planStep = finding({
      id: 'plan-step',
      observationRole: 'symptom',
      title: 'Delegated plan step was never executed',
      causalRelations: [relation('cross-agent', 'plan-step')],
    });

    const grouping = buildCausalGrouping([planStep, crossAgent]);

    expect(grouping.ordered.map((item) => item.id)).toEqual(['cross-agent', 'plan-step']);
    expect(isNestedSymptom(grouping, planStep)).toBe(true);
    expect(nestedSymptomCount(grouping, crossAgent)).toBe(1);
    expect(findingRootRelation(planStep)?.rootFindingId).toBe('cross-agent');
  });

  it('keeps roots and symptoms in their relative input order within a group', () => {
    const root1 = finding({ id: 'r1', observationRole: 'root' });
    const root2 = finding({ id: 'r2', observationRole: 'root' });
    const s1 = finding({
      id: 's1',
      observationRole: 'symptom',
      causalRelations: [relation('r1', 's1')],
    });
    const s2 = finding({
      id: 's2',
      observationRole: 'symptom',
      causalRelations: [relation('r2', 's2')],
    });

    const grouping = buildCausalGrouping([root2, s2, root1, s1]);

    expect(grouping.ordered.map((item) => item.id)).toEqual(['r2', 's2', 'r1', 's1']);
  });

  it('keeps a symptom whose root is absent visible as a standalone finding', () => {
    const orphan = finding({
      id: 'orphan',
      observationRole: 'symptom',
      causalRelations: [relation('missing', 'orphan')],
    });
    const independent = finding({ id: 'ind' });

    const grouping = buildCausalGrouping([orphan, independent]);

    expect(isNestedSymptom(grouping, orphan)).toBe(false);
    expect(grouping.ordered.map((item) => item.id)).toEqual(['orphan', 'ind']);
  });

  it('treats a finding with no relation edges as standalone', () => {
    const symptom = finding({ id: 'solo', observationRole: 'symptom', causalRelations: [] });

    const grouping = buildCausalGrouping([symptom]);

    expect(isNestedSymptom(grouping, symptom)).toBe(false);
    expect(grouping.ordered.map((item) => item.id)).toEqual(['solo']);
  });
});

describe('causal relation helpers', () => {
  it('finds the root edge for a symptom finding', () => {
    const findingSymptom = finding({
      id: 'symptom',
      observationRole: 'symptom',
      causalRelations: [relation('root', 'symptom', 0.7), relation('other', 'other-symptom')],
    });
    const edge = findingRootRelation(findingSymptom);
    expect(edge?.rootFindingId).toBe('root');
    expect(edge?.confidence).toBe(0.7);
  });

  it('finds downstream symptom edges for a root finding', () => {
    const findingRoot = finding({
      id: 'root',
      observationRole: 'root',
      causalRelations: [
        relation('root', 'symptom-a', 0.9),
        relation('root', 'symptom-b', 0.6),
        relation('other', 'symptom-c'),
      ],
    });
    const edges = findingSymptomRelations(findingRoot);
    expect(edges.map((edge) => edge.symptomFindingId).sort()).toEqual(['symptom-a', 'symptom-b']);
  });
});

describe('findingObservationRoleBadge', () => {
  it('returns a warning badge for root and muted badge for symptom', () => {
    expect(findingObservationRoleBadge('root')).toEqual({
      label: 'Root cause',
      variant: 'warning',
    });
    expect(findingObservationRoleBadge('symptom')).toEqual({
      label: 'Symptom',
      variant: 'secondary',
    });
    expect(findingObservationRoleBadge('independent')).toBeNull();
    expect(findingObservationRoleBadge(undefined)).toBeNull();
  });
});

describe('sortReviewHistoryDesc', () => {
  it('orders newest entries first', () => {
    const history = [
      { id: 'old', reviewedAt: 100 },
      { id: 'new', reviewedAt: 300 },
      { id: 'mid', reviewedAt: 200 },
    ] as FindingWithWorkItem['reviewHistory'];
    expect(sortReviewHistoryDesc(history).map((entry) => entry.id)).toEqual(['new', 'mid', 'old']);
  });
});
