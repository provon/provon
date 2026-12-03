import { describe, expect, it, vi } from 'vitest';
import type { Finding } from '../findings/finding.js';
import type { FindingStore } from '../findings/store.js';
import type {
  ExternalFindingWorkItemSnapshot,
  FindingHandoff,
  FindingWorkItem,
  FindingWorkItemAdapter,
} from './types.js';
import type { FindingWorkItemStore } from './store.js';
import { FindingHandoffError, FindingHandoffService, buildWorkItemBody } from './service.js';

const projectId = 'project-1';

describe('FindingHandoffService', () => {
  it('creates a handoff, materializes a work item, then confirms the Finding', async () => {
    const findingStore = fakeFindingStore();
    const store = fakeWorkItemStore();
    const adapter = fakeAdapter();
    const service = new FindingHandoffService(
      findingStore,
      store,
      [adapter],
      () => 100,
      () => 'fh-1',
      () => 'fwi-1',
      () => 'claim-1',
    );

    await expect(
      service.start(projectId, 'fnd-1', { provider: 'github', destination: { owner: ' acme ' } }),
    ).resolves.toMatchObject({ id: 'fwi-1', handoffId: 'fh-1', status: 'todo' });
    expect(adapter.create).toHaveBeenCalledWith(
      projectId,
      expect.objectContaining({ handoffId: 'fh-1', destination: { owner: 'acme' } }),
    );
    expect(findingStore.updateFinding).toHaveBeenCalledWith(projectId, 'fnd-1', {
      reviewStatus: 'confirmed',
    });
  });

  it('marks only the handoff failed when provider creation fails', async () => {
    const findingStore = fakeFindingStore();
    const store = fakeWorkItemStore();
    const adapter = fakeAdapter({
      create: vi.fn(async () => {
        throw new Error('provider unavailable');
      }),
    });
    const service = new FindingHandoffService(
      findingStore,
      store,
      [adapter],
      () => 100,
      () => 'fh-1',
      () => 'fwi-1',
      () => 'claim-1',
    );

    await expect(service.start(projectId, 'fnd-1', { provider: 'github' })).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
    expect(store.failHandoff).toHaveBeenCalledWith(projectId, 'fh-1', {
      claimToken: 'claim-1',
      message: 'provider unavailable',
      failedAt: 100,
    });
    expect(store.completeHandoff).not.toHaveBeenCalled();
    expect(findingStore.updateFinding).not.toHaveBeenCalled();
  });

  it('retries only a current failed handoff', async () => {
    const findingStore = fakeFindingStore();
    const store = fakeWorkItemStore({ status: 'pending' });
    const service = new FindingHandoffService(findingStore, store, [fakeAdapter()]);

    await expect(service.retry(projectId, 'fnd-1', 'fh-1')).rejects.toEqual(
      expect.objectContaining<FindingHandoffError>({ code: 'HANDOFF_NOT_RETRYABLE' }),
    );
  });

  it('builds a provider-neutral repair body from Finding evidence', () => {
    const body = buildWorkItemBody(finding());
    expect(body).toContain('## Goal');
    expect(body).toContain('1000 - 2000');
    expect(body).toContain('trace trace-9');
  });
});

function fakeFindingStore(): FindingStore {
  return {
    getFinding: vi.fn(async () => finding()),
    updateFinding: vi.fn(async () => finding({ reviewStatus: 'confirmed' })),
  } as unknown as FindingStore;
}

function fakeWorkItemStore(handoffOverrides: Partial<FindingHandoff> = {}): FindingWorkItemStore {
  let currentHandoff = handoff(handoffOverrides);
  const item = workItem();
  return {
    createHandoff: vi.fn(async () => ({ handoff: currentHandoff, created: true })),
    getHandoff: vi.fn(async () => currentHandoff),
    getCurrentHandoffForFinding: vi.fn(async () => null),
    listCurrentHandoffsForFindingIds: vi.fn(async () => []),
    claimHandoff: vi.fn(async (_projectId, _handoffId, input) => {
      currentHandoff = {
        ...currentHandoff,
        status: 'pending',
        claimToken: input.claimToken,
        claimExpiresAt: input.claimExpiresAt,
      };
      return currentHandoff;
    }),
    completeHandoff: vi.fn(async (_projectId, _handoffId, input) => ({
      ...item,
      id: input.workItemId,
      handoffId: currentHandoff.id,
    })),
    failHandoff: vi.fn(async (_projectId, _handoffId, input) => {
      currentHandoff = {
        ...currentHandoff,
        status: 'failed',
        lastError: input.message,
        claimToken: null,
        claimExpiresAt: null,
      };
      return currentHandoff;
    }),
    abandonHandoff: vi.fn(async () => ({ ...currentHandoff, isCurrent: false })),
    get: vi.fn(async () => item),
    getPrimaryForFinding: vi.fn(async () => null),
    listPrimaryForFindingIds: vi.fn(async () => []),
    listForFinding: vi.fn(async () => []),
    listSyncable: vi.fn(async () => []),
    updateSnapshot: vi.fn(async () => item),
    markSyncError: vi.fn(async () => item),
  };
}

function fakeAdapter(
  overrides: Partial<FindingWorkItemAdapter> = {},
): FindingWorkItemAdapter & { create: ReturnType<typeof vi.fn> } {
  return {
    provider: 'github',
    findExisting: vi.fn(async () => null),
    create: vi.fn(async () => snapshot()),
    fetch: vi.fn(async () => snapshot()),
    ...overrides,
  } as FindingWorkItemAdapter & { create: ReturnType<typeof vi.fn> };
}

function handoff(overrides: Partial<FindingHandoff> = {}): FindingHandoff {
  return {
    id: 'fh-1',
    findingId: 'fnd-1',
    provider: 'github',
    destination: { owner: 'acme' },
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

function workItem(): FindingWorkItem {
  return {
    id: 'fwi-1',
    handoffId: 'fh-1',
    findingId: 'fnd-1',
    provider: 'github',
    destination: { owner: 'acme', repo: 'app' },
    externalId: '42',
    externalKey: 'acme/app#42',
    url: 'https://github.com/acme/app/issues/42',
    status: 'todo',
    nativeStatusId: 'open',
    nativeStatusName: 'Open',
    syncStatus: 'synced',
    remoteUpdatedAt: 100,
    lastSyncedAt: 100,
    lastError: null,
    isPrimary: true,
    createdAt: 100,
    updatedAt: 100,
  };
}

function snapshot(): ExternalFindingWorkItemSnapshot {
  return {
    destination: { owner: 'acme', repo: 'app' },
    externalId: '42',
    externalKey: 'acme/app#42',
    url: 'https://github.com/acme/app/issues/42',
    status: 'todo',
    nativeStatusId: 'open',
    nativeStatusName: 'Open',
    remoteUpdatedAt: 100,
    verification: 'unverified',
  };
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'fnd-1',
    title: 'Timeout',
    summary: 'Trace trace-9 timed out.',
    rootCauseSummary: null,
    suggestedFix: 'Fix the timeout.',
    evidenceRefs: [],
    evidenceWindow: { startMs: 1000, endMs: 2000 },
    diagnosticAnchor: {
      conversationId: null,
      traceId: 'trace-9',
      spanId: null,
      eventId: null,
      occurredAt: null,
      quotes: [],
    },
    reviewStatus: 'unreviewed',
    analysisRevision: 'rev-1',
    ...overrides,
  } as Finding;
}
