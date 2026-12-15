import { describe, expect, it } from 'vitest';
import { FINDING_STAGES } from '@provon/diagnostics/taxonomy/finding-types';
import type { FindingWithWorkItem as Finding } from '@provon/diagnostics/findings/views';
import {
  findingStage,
  findingStageLabels,
  findingTypeKey,
  findingTypeLabel,
} from './finding-stage-model';

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'finding-1',
    clusterFingerprint: 'cluster-1',
    fingerprintVersion: 'v1',
    reviewStatus: 'unreviewed',
    dismissalReason: null,
    resolutionStatus: 'unresolved',
    severity: 'high',
    observationRole: 'independent',
    causalRelations: [],
    reviewHistory: [],
    diagnosticScore: 0.8,
    diagnosticConfidence: 0.8,
    title: 'T',
    summary: null,
    rootCauseSummary: null,
    suggestedFix: null,
    metadata: {},
    categoryKey: 'runtime-interruption',
    stage: 'runtime',
    categoryLabel: 'Runtime Interruption',
    admissionSource: 'deterministic',
    firstSeenAt: 1,
    lastSeenAt: 1,
    conversationOccurrences: [],
    diagnosticAnchor: null,
    evidence: [],
    evidenceWindow: { startMs: 1, endMs: 2 },
    analysisRevision: 'r1',
    evidenceSnapshotRevision: null,
    evidenceThroughMs: 2,
    createdAt: 1,
    updatedAt: 1,
    reviewedAt: null,
    resolvedAt: null,
    regressedAt: null,
    workItem: null,
    ...overrides,
  } as Finding;
}

describe('finding-stage-model', () => {
  it('findingTypeKey returns the finding type verbatim', () => {
    expect(findingTypeKey(finding())).toBe('runtime-interruption');
    expect(findingTypeKey(finding({ categoryKey: 'unsupported-claim' }))).toBe('unsupported-claim');
  });

  it('findingTypeLabel returns the type label', () => {
    expect(findingTypeLabel(finding())).toBe('Runtime Interruption');
    expect(findingTypeLabel(finding({ categoryLabel: 'Unsupported Claim' }))).toBe(
      'Unsupported Claim',
    );
  });

  it('findingStage returns the agent-loop stage', () => {
    expect(findingStage(finding())).toBe('runtime');
    expect(findingStage(finding({ stage: 'planning' }))).toBe('planning');
  });

  it('exposes a human label for every stage', () => {
    for (const stage of FINDING_STAGES) {
      expect(findingStageLabels[stage]).toEqual(expect.any(String));
    }
  });
});
