import { describe, expect, it } from 'vitest';
import type { FindingWithWorkItem } from '@provon/diagnostics/findings/views';
import type { FindingHandoff, FindingWorkItem } from '@provon/diagnostics/work-items';
import { findingActionState } from './finding-actions';

describe('findingActionState', () => {
  it('allows a finding without repair state to be resolved or dismissed', () => {
    expect(findingActionState(finding(), new Set())).toMatchObject({
      canDismiss: true,
      canResolveManually: true,
      canRetryHandoff: false,
    });
  });

  it('offers retry and abandon for a failed handoff', () => {
    expect(
      findingActionState(
        finding({ handoff: handoff({ status: 'failed', lastError: 'provider down' }) }),
        new Set(['github']),
      ),
    ).toMatchObject({
      canAbandonHandoff: true,
      canDismiss: true,
      canReplaceHandoff: false,
      canRetryHandoff: true,
    });
  });

  it('allows canceled work items to be dismissed or replaced', () => {
    expect(
      findingActionState(
        finding({
          handoff: handoff({ status: 'completed', workItemId: 'work-item-1' }),
          workItem: workItem({ status: 'canceled' }),
        }),
        new Set(['github', 'linear']),
      ),
    ).toMatchObject({
      canAbandonHandoff: false,
      canDismiss: true,
      canReplaceHandoff: true,
      canResolveManually: true,
    });
  });

  it('enables confirmation only for unreviewed findings', () => {
    expect(findingActionState(finding(), new Set())).toMatchObject({ canConfirm: false });
    expect(findingActionState(finding({ reviewStatus: 'unreviewed' }), new Set())).toMatchObject({
      canConfirm: true,
    });
  });

  it('offers provider replacement when the current work item provider is disconnected', () => {
    expect(
      findingActionState(
        finding({
          handoff: handoff({ status: 'completed', workItemId: 'work-item-1' }),
          workItem: workItem({ status: 'todo', syncStatus: 'error' }),
        }),
        new Set(['linear']),
      ),
    ).toMatchObject({
      canAbandonHandoff: false,
      canDismiss: false,
      canReplaceHandoff: true,
      canRetryHandoff: false,
      providerConnected: false,
    });
  });
});

function finding(overrides: Partial<FindingWithWorkItem> = {}): FindingWithWorkItem {
  return {
    id: 'finding-1',
    clusterFingerprint: 'cluster-1',
    fingerprintVersion: 'finding-cluster-v1',
    reviewStatus: 'confirmed',
    dismissalReason: null,
    resolutionStatus: 'unresolved',
    severity: 'high',
    observationRole: 'independent',
    causalRelations: [],
    reviewHistory: [],
    diagnosticScore: 0.9,
    diagnosticConfidence: 0.8,
    title: 'Finding title',
    summary: 'Summary',
    rootCauseSummary: 'Cause',
    suggestedFix: 'Fix',
    metadata: {},
    categoryKey: 'runtime_error',
    stage: 'runtime',
    categoryLabel: 'Runtime',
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
    reviewedAt: 150,
    resolvedAt: null,
    regressedAt: null,
    handoff: null,
    workItem: null,
    ...overrides,
  };
}

function handoff(overrides: Partial<FindingHandoff> = {}): FindingHandoff {
  return {
    id: 'handoff-1',
    findingId: 'finding-1',
    provider: 'github',
    destination: {},
    status: 'pending',
    workItemId: null,
    replacesWorkItemId: null,
    lastError: null,
    claimToken: null,
    claimExpiresAt: null,
    isCurrent: true,
    createdAt: 100,
    updatedAt: 100,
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
    status: 'todo',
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
