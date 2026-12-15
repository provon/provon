import { describe, expect, it } from 'vitest';
import type { FindingWithWorkItem as Finding } from '@provon/diagnostics/findings/views';
import type { FindingWorkItem } from '@provon/diagnostics/work-items';
import {
  getFindingLifecycleStage,
  buildFindingQueueCards,
  getFindingQueue,
  normalizeFindingQueueView,
} from './finding-queue-model';

describe('getFindingQueue', () => {
  it('collapses the review lifecycle into three user-facing buckets', () => {
    expect(getFindingQueue(finding({ reviewStatus: 'unreviewed' }))).toBe('active');
    expect(getFindingQueue(finding({ reviewStatus: 'confirmed' }))).toBe('active');
    expect(getFindingQueue(finding({ reviewStatus: 'confirmed', workItem: workItem() }))).toBe(
      'active',
    );
    expect(
      getFindingQueue(finding({ resolutionStatus: 'awaiting_verification', workItem: workItem() })),
    ).toBe('active');
    expect(getFindingQueue(finding({ workItem: workItem({ status: 'done' }) }))).toBe('active');
    expect(getFindingQueue(finding({ resolutionStatus: 'resolved' }))).toBe('resolved');
    expect(getFindingQueue(finding({ reviewStatus: 'dismissed' }))).toBe('ignored');
  });

  it('treats dismissal as terminal even when a resolution or work item exists', () => {
    expect(
      getFindingQueue(
        finding({
          reviewStatus: 'dismissed',
          resolutionStatus: 'resolved',
          workItem: workItem(),
        }),
      ),
    ).toBe('ignored');
  });
});

describe('getFindingLifecycleStage', () => {
  it('preserves the detailed stage for status display', () => {
    expect(getFindingLifecycleStage(finding({ reviewStatus: 'unreviewed' }))).toBe('needs_review');
    expect(getFindingLifecycleStage(finding({ reviewStatus: 'confirmed' }))).toBe('action_needed');
    expect(
      getFindingLifecycleStage(finding({ reviewStatus: 'confirmed', workItem: workItem() })),
    ).toBe('in_repair');
    expect(
      getFindingLifecycleStage(
        finding({ resolutionStatus: 'awaiting_verification', workItem: workItem() }),
      ),
    ).toBe('verify');
    expect(getFindingLifecycleStage(finding({ resolutionStatus: 'resolved' }))).toBe('resolved');
    expect(getFindingLifecycleStage(finding({ reviewStatus: 'dismissed' }))).toBe('dismissed');
  });
});

describe('buildFindingQueueCards', () => {
  it('counts the three simplified queues and renders the all metric', () => {
    const queueCards = buildFindingQueueCards({
      byQueue: { all: 4, active: 3, resolved: 1, ignored: 0 },
      bySeverity: { high: 4 },
      byCategoryFamily: {},
    });
    const byId = Object.fromEntries(queueCards.map((card) => [card.id, card]));

    expect(byId.all.count).toBe(4);
    expect(byId.all.metric).toBe('4 findings');
    expect(byId.active.count).toBe(3);
    expect(byId.resolved.count).toBe(1);
    expect(byId.ignored.count).toBe(0);
  });
});

describe('normalizeFindingQueueView', () => {
  it('accepts known queue ids and uses the supplied fallback', () => {
    expect(normalizeFindingQueueView('active')).toBe('active');
    expect(normalizeFindingQueueView('unknown')).toBe('all');
    expect(normalizeFindingQueueView(null)).toBe('all');
    expect(normalizeFindingQueueView('unknown', 'active')).toBe('active');
  });
});

function finding(overrides: Partial<Finding> = {}): Finding {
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
    handoff: null,
    workItem: null,
    ...overrides,
  };
}

function workItem(overrides: Partial<FindingWorkItem> = {}): FindingWorkItem {
  return {
    id: 'work-item-1',
    handoffId: 'handoff-1',
    findingId: 'finding-1',
    provider: 'github',
    destination: {},
    externalId: '42',
    externalKey: 'acme/app#42',
    url: 'https://example.com/42',
    status: 'doing',
    nativeStatusId: null,
    nativeStatusName: null,
    syncStatus: 'synced',
    remoteUpdatedAt: null,
    lastSyncedAt: 100,
    lastError: null,
    isPrimary: true,
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}
