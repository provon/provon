import { describe, expect, it, vi } from 'vitest';
import { createDiagnosticRunTask } from './tasks.js';
import type { DiagnosticRunRecord } from './run-record.js';
import type { WarehouseUsageRecorder } from '../bindings/warehouse-usage-recorder.js';
import { DiagnosticMeteringRecorder } from './metering.js';

function record(overrides: Partial<DiagnosticRunRecord> = {}): DiagnosticRunRecord {
  return {
    job: createDiagnosticRunTask({
      projectId: 'project_1',
      conversationId: 'conversation_1',
      ruleIds: ['rule_1'],
      traceIds: ['trace_1'],
      revision: 'revision_1',
      evidenceSnapshotRef: 'snapshot_1',
      evidenceSnapshotRevision: 'snapshot_revision_1',
      activityWatermark: 100,
      origin: 'on_demand',
      availableAt: 100,
      createdAt: 100,
    }),
    attempt: 2,
    startedAt: 100,
    finishedAt: 120,
    status: 'completed',
    traceIds: ['trace_1'],
    resultCount: 1,
    analysisPerformed: true,
    ...overrides,
  };
}

function usageRecorder(): WarehouseUsageRecorder & { commit: ReturnType<typeof vi.fn> } {
  return {
    commit: vi.fn(async () => ({ committed: true, factsCommitted: 1 })),
  } as unknown as WarehouseUsageRecorder & { commit: ReturnType<typeof vi.fn> };
}

describe('DiagnosticMeteringRecorder', () => {
  it.each(['completed', 'skipped'] as const)(
    'records performed %s diagnosis with task id as idempotency source',
    async (status) => {
      const usage = usageRecorder();
      const input = record({ status, resultCount: 0 });
      const recorder = new DiagnosticMeteringRecorder(usage, {
        resolveOrganizationId: async () => 'org_1',
      });
      await recorder.record(input);
      expect(usage.commit).toHaveBeenCalledWith({
        facts: [
          {
            organizationId: 'org_1',
            projectId: 'project_1',
            meter: 'diagnosis_runs',
            meteredObjectId: input.job.id,
            usageUnits: 1,
            occurredAt: 120,
          },
        ],
      });
    },
  );

  it.each(['completed', 'skipped', 'failed'] as const)(
    'does not record usage for unperformed %s work',
    async (status) => {
      const usage = usageRecorder();
      const resolveOrganizationId = vi.fn(async () => 'org_1');
      await new DiagnosticMeteringRecorder(usage, { resolveOrganizationId }).record(
        record({ status, analysisPerformed: false }),
      );
      expect(usage.commit).not.toHaveBeenCalled();
      expect(resolveOrganizationId).not.toHaveBeenCalled();
    },
  );

  it('propagates recorder failures instead of silently losing usage facts', async () => {
    const usage = usageRecorder();
    usage.commit.mockRejectedValue(new Error('recorder unavailable'));
    await expect(
      new DiagnosticMeteringRecorder(usage, { resolveOrganizationId: async () => 'org_1' }).record(
        record(),
      ),
    ).rejects.toThrow('recorder unavailable');
  });
});
