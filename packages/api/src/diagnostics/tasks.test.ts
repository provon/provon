import { describe, expect, it } from 'vitest';
import {
  createDiagnosticRunTask,
  createDiagnosticBackfillTask,
  continueDiagnosticBackfill,
  isDiagnosticTask,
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
describe('diagnostic tasks', () => {
  it('normalizes rule ids and retains one scope across run revisions', () => {
    const first = createDiagnosticRunTask(runInput);
    const next = createDiagnosticRunTask({ ...runInput, revision: 'r2' });
    expect(first.ruleIds).toEqual(['rule-1', 'rule-2']);
    expect(first.scopeKey).toBe(next.scopeKey);
    expect(first.id).not.toBe(next.id);
    expect(isDiagnosticTask(first)).toBe(true);
    expect(first).not.toHaveProperty('payload');
    expect(first).not.toHaveProperty('role');
  });
  it('keeps stable backfill scope and distinct page identities', () => {
    const first = createDiagnosticBackfillTask(backfillInput);
    const next = continueDiagnosticBackfill(first, {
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
    expect(isDiagnosticTask(next)).toBe(true);
  });
  it.each([
    null,
    [],
    {},
    { ...createDiagnosticRunTask(runInput), kind: 'foreign.kind' },
    { ...createDiagnosticRunTask(runInput), ruleIds: [] },
    { ...createDiagnosticRunTask(runInput), ruleIds: [1] },
    { ...createDiagnosticRunTask(runInput), activityWatermark: NaN },
    { ...createDiagnosticRunTask(runInput), evidenceSnapshotRef: '' },
    { ...createDiagnosticRunTask(runInput), origin: 'foreign' },
    { ...createDiagnosticRunTask(runInput), traceIds: Array.from({ length: 513 }, () => 'trace') },
    { ...createDiagnosticRunTask(runInput), backfillId: '' },
    { ...createDiagnosticRunTask(runInput), createdAt: Infinity },
  ])('rejects an invalid run message %#', (value) => expect(isDiagnosticTask(value)).toBe(false));
  it.each([
    { cursor: {} },
    { window: { startMs: 100, endMs: 0 } },
    { ruleId: '' },
    { page: 0.5 },
    { scannedConversations: 101 },
    { runsCreated: -1 },
    { maxConversations: 0 },
  ])('rejects invalid backfill fields %#', (fields) =>
    expect(isDiagnosticTask({ ...createDiagnosticBackfillTask(backfillInput), ...fields })).toBe(
      false,
    ),
  );
  it('rejects invalid input before dispatch', () => {
    expect(() => createDiagnosticRunTask({ ...runInput, ruleIds: [] })).toThrow(
      'diagnostic rule ids are required',
    );
    expect(() => createDiagnosticBackfillTask({ ...backfillInput, endMs: 0 })).toThrow(
      'Invalid diagnostic backfill',
    );
  });
});
