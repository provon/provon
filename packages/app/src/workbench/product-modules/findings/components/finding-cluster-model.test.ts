import { describe, expect, it } from 'vitest';
import type { FindingWithWorkItem } from '@provon/diagnostics/findings/views';
import {
  buildFindingClusterGroups,
  formatConfidence,
  parseMinConfidence,
} from './finding-cluster-model';

describe('buildFindingClusterGroups', () => {
  it('groups findings sharing a clusterFingerprint into one cluster', () => {
    const a = finding({ id: 'a', clusterFingerprint: 'fp-1', diagnosticConfidence: 0.6 });
    const b = finding({ id: 'b', clusterFingerprint: 'fp-1', diagnosticConfidence: 0.9 });
    const c = finding({ id: 'c', clusterFingerprint: 'fp-2' });

    const groups = buildFindingClusterGroups([a, b, c]);

    expect(groups).toHaveLength(2);
    expect(groups[0]!.fingerprint).toBe('fp-1');
    expect(groups[0]!.findings.map((f) => f.id)).toEqual(['a', 'b']);
    expect(groups[1]!.fingerprint).toBe('fp-2');
  });

  it('aggregates confidence range, worst severity, and first/last seen times', () => {
    const a = finding({
      id: 'a',
      clusterFingerprint: 'fp-1',
      severity: 'medium',
      diagnosticConfidence: 0.4,
      firstSeenAt: 300,
      lastSeenAt: 400,
    });
    const b = finding({
      id: 'b',
      clusterFingerprint: 'fp-1',
      severity: 'critical',
      diagnosticConfidence: 0.95,
      firstSeenAt: 100,
      lastSeenAt: 500,
    });

    const [group] = buildFindingClusterGroups([a, b]);

    expect(group!.minConfidence).toBe(0.4);
    expect(group!.maxConfidence).toBe(0.95);
    expect(group!.severity).toBe('critical');
    expect(group!.firstSeenAt).toBe(100);
    expect(group!.lastSeenAt).toBe(500);
  });

  it('counts distinct conversations across cluster members', () => {
    const occ = (conversationId: string) => ({
      conversationId,
      latestTraceId: null,
      detectionTimestamps: [100],
      trimmedDetectionCount: 0,
    });
    const a = finding({
      id: 'a',
      clusterFingerprint: 'fp-1',
      conversationOccurrences: [occ('c1'), occ('c2')],
    });
    const b = finding({
      id: 'b',
      clusterFingerprint: 'fp-1',
      conversationOccurrences: [occ('c2'), occ('c3')],
    });

    const [group] = buildFindingClusterGroups([a, b]);

    expect(group!.impact).toBe(3);
  });

  it('falls back to the finding id when clusterFingerprint is missing', () => {
    const a = finding({ id: 'a', clusterFingerprint: undefined as unknown as string });
    const groups = buildFindingClusterGroups([a]);
    expect(groups[0]!.fingerprint).toBe('a');
  });
});

describe('parseMinConfidence', () => {
  it('accepts only the predefined thresholds', () => {
    expect(parseMinConfidence('0.5')).toBe(0.5);
    expect(parseMinConfidence('0.9')).toBe(0.9);
  });

  it('returns null for absent or invalid values', () => {
    expect(parseMinConfidence(null)).toBeNull();
    expect(parseMinConfidence('')).toBeNull();
    expect(parseMinConfidence('0.42')).toBeNull();
    expect(parseMinConfidence('abc')).toBeNull();
  });
});

describe('formatConfidence', () => {
  it('formats a 0–1 confidence as a percentage', () => {
    expect(formatConfidence(0.725)).toBe('73%');
  });
});

function finding(overrides: Partial<FindingWithWorkItem> = {}): FindingWithWorkItem {
  return {
    id: 'finding-1',
    clusterFingerprint: 'cluster-1',
    fingerprintVersion: 'finding-cluster-v1',
    reviewStatus: 'unreviewed',
    dismissalReason: null,
    resolutionStatus: 'unresolved',
    severity: 'high',
    diagnosticScore: 0.9,
    diagnosticConfidence: 0.8,
    title: 'Finding title',
    summary: 'Summary',
    rootCauseSummary: 'Cause',
    suggestedFix: 'Fix',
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
  } as FindingWithWorkItem;
}
