import { describe, expect, it } from 'vitest';
import type { FindingHandoff, FindingWorkItem } from './types.js';
import { handoffIsRetryable, workItemBlocksFindingLifecycle } from './policies.js';

describe('workItemBlocksFindingLifecycle', () => {
  it('blocks only for non-terminal primary work items', () => {
    expect(workItemBlocksFindingLifecycle(workItem({ status: 'todo' }))).toBe(true);
    expect(workItemBlocksFindingLifecycle(workItem({ status: 'doing' }))).toBe(true);
    expect(workItemBlocksFindingLifecycle(workItem({ status: 'done' }))).toBe(false);
    expect(workItemBlocksFindingLifecycle(workItem({ status: 'canceled' }))).toBe(false);
    expect(workItemBlocksFindingLifecycle(workItem({ isPrimary: false }))).toBe(false);
    expect(workItemBlocksFindingLifecycle(null)).toBe(false);
  });
});

describe('handoffIsRetryable', () => {
  it('allows retries only for the current failed handoff', () => {
    expect(handoffIsRetryable(handoff({ status: 'failed', isCurrent: true }))).toBe(true);
    expect(handoffIsRetryable(handoff({ status: 'pending' }))).toBe(false);
    expect(handoffIsRetryable(handoff({ status: 'completed' }))).toBe(false);
    expect(handoffIsRetryable(handoff({ status: 'failed', isCurrent: false }))).toBe(false);
  });
});

function handoff(overrides: Partial<FindingHandoff> = {}): FindingHandoff {
  return {
    id: 'fh-1',
    findingId: 'fnd-1',
    provider: 'github',
    destination: {},
    status: 'pending',
    workItemId: null,
    replacesWorkItemId: null,
    lastError: null,
    claimToken: null,
    claimExpiresAt: null,
    isCurrent: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function workItem(overrides: Partial<FindingWorkItem> = {}): FindingWorkItem {
  return {
    id: 'fwi-1',
    handoffId: 'fh-1',
    findingId: 'fnd-1',
    provider: 'github',
    destination: {},
    externalId: '42',
    externalKey: 'acme/app#42',
    url: 'https://example.com/42',
    status: 'todo',
    nativeStatusId: 'open',
    nativeStatusName: 'Open',
    syncStatus: 'synced',
    remoteUpdatedAt: 1,
    lastSyncedAt: 1,
    lastError: null,
    isPrimary: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}
