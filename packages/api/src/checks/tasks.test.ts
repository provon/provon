import { describe, expect, it } from 'vitest';
import {
  createCheckRunTask,
  createCheckBackfillTask,
  continueCheckBackfill,
  isCheckTask,
} from './tasks.js';
const runInput = {
  projectId: 'project-1',
  conversationId: 'conversation-1',
  ruleIds: [' rule-2 ', 'rule-1', 'rule-1'],
  traceIds: ['trace-1'],
  revision: 'r1',
  evidenceSnapshotRef: 'snapshot-1',
  evidenceSnapshotRevision: 'snapshot-r1',
  activityWatermark: 100,
  origin: 'automatic' as const,
  availableAt: 100,
  createdAt: 100,
};
const backfillInput = {
  backfillId: 'bf1',
  projectId: 'project-1',
  ruleId: 'rule-1',
  startMs: 0,
  endMs: 100,
  maxConversations: 100,
  createdAt: 10,
};
describe('check tasks', () => {
  it('normalizes rule ids and retains one scope across run revisions', () => {
    const first = createCheckRunTask(runInput);
    const next = createCheckRunTask({ ...runInput, revision: 'r2' });
    expect(first.ruleIds).toEqual(['rule-1', 'rule-2']);
    expect(first.scopeKey).toBe(next.scopeKey);
    expect(first.id).not.toBe(next.id);
    expect(isCheckTask(first)).toBe(true);
    expect(first).not.toHaveProperty('payload');
    expect(first).not.toHaveProperty('role');
  });
  it('keeps stable backfill scope and distinct page identities', () => {
    const first = createCheckBackfillTask(backfillInput);
    const next = continueCheckBackfill(first, {
      cursor: { conversationId: 'conversation-1', lastActivityAt: 50 },
      scannedConversations: 25,
      runsCreated: 20,
      createdAt: 20,
    });
    expect(next.scopeKey).toBe(first.scopeKey);
    expect(next.id).not.toBe(first.id);
    expect(next).toMatchObject({
      page: 1,
      scannedConversations: 25,
      runsCreated: 20,
      ruleId: 'rule-1',
    });
    expect(isCheckTask(next)).toBe(true);
  });
  it.each([
    null,
    [],
    {},
    { ...createCheckRunTask(runInput), kind: 'foreign.kind' },
    { ...createCheckRunTask(runInput), ruleIds: [] },
    { ...createCheckRunTask(runInput), ruleIds: [1] },
    { ...createCheckRunTask(runInput), activityWatermark: NaN },
    { ...createCheckRunTask(runInput), evidenceSnapshotRef: '' },
    { ...createCheckRunTask(runInput), origin: 'foreign' },
    { ...createCheckRunTask(runInput), traceIds: Array.from({ length: 513 }, () => 'trace') },
    { ...createCheckRunTask(runInput), backfillId: '' },
    { ...createCheckRunTask(runInput), createdAt: Infinity },
  ])('rejects an invalid run message %#', (value) => expect(isCheckTask(value)).toBe(false));
  it.each([
    { cursor: {} },
    { window: { startMs: 100, endMs: 0 } },
    { ruleId: '' },
    { page: 0.5 },
    { scannedConversations: 101 },
    { runsCreated: -1 },
    { maxConversations: 0 },
  ])('rejects invalid backfill fields %#', (fields) =>
    expect(isCheckTask({ ...createCheckBackfillTask(backfillInput), ...fields })).toBe(false),
  );
  it('rejects invalid input before dispatch', () => {
    expect(() => createCheckRunTask({ ...runInput, ruleIds: [] })).toThrow(
      'check rule ids are required',
    );
    expect(() => createCheckBackfillTask({ ...backfillInput, endMs: 0 })).toThrow(
      'Invalid check backfill',
    );
  });
});
