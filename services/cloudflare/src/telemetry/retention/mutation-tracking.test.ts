import { beforeEach, describe, expect, it, vi } from 'vitest';
import { telemetryMutationTrackingExecutorOptions } from './mutation-tracking.js';

const retentionStateMock = vi.hoisted(() => ({
  markOrganizationTelemetryMutation: vi.fn(),
}));

vi.mock('@provon/meta-store/observability/project-retention-store', () => ({
  markOrganizationTelemetryMutation: retentionStateMock.markOrganizationTelemetryMutation,
}));

describe('telemetry retention mutation tracking', () => {
  beforeEach(() => {
    retentionStateMock.markOrganizationTelemetryMutation.mockReset();
    retentionStateMock.markOrganizationTelemetryMutation.mockResolvedValue(undefined);
  });

  it('tracks the oldest event date from retention-managed rows', async () => {
    const options = telemetryMutationTrackingExecutorOptions({} as never);

    await options.onAppendCommitted?.(
      {
        organizationId: 'org_1',
        rows: {
          spans: [{ event_date: '2026-01-02' }, { event_date: '2025-12-31' }],
          logs: [{ event_date: '2026-01-01' }],
        },
      },
      { rowsAppended: 3 },
    );

    expect(retentionStateMock.markOrganizationTelemetryMutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        organizationId: 'org_1',
        oldestEventDate: '2025-12-31',
      }),
    );
  });
});
