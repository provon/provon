import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWorkerTelemetryDataRetentionOnce } from './job.js';

const mocks = vi.hoisted(() => ({
  listProjectRetentionTargets: vi.fn(),
  deleteExpiredTelemetryBlobs: vi.fn(),
}));

vi.mock('@provon/meta-store/observability/project-retention-store', () => ({
  listProjectRetentionTargets: mocks.listProjectRetentionTargets,
}));
vi.mock('@provon/telemetry-store/retention/duckdb-retention', () => ({
  deleteExpiredTelemetryBlobs: mocks.deleteExpiredTelemetryBlobs,
}));

describe('runWorkerTelemetryDataRetentionOnce', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deleteExpiredTelemetryBlobs.mockResolvedValue(3);
  });

  it('prunes soft-deleted projects through the neutral project retention store', async () => {
    mocks.listProjectRetentionTargets.mockResolvedValue([
      { projectId: 'p_1', organizationId: 'o_1', retentionDays: 0, cutoffMs: 10 },
    ]);

    const result = await runWorkerTelemetryDataRetentionOnce({
      metaDb: {} as never,
      env: {},
      nowMs: 10,
    });

    expect(result.projectsProcessed).toBe(1);
    expect(result.organizationsProcessed).toBe(0);
    expect(result.rowsDeleted.blobs).toBe(3);
    expect(mocks.listProjectRetentionTargets).toHaveBeenCalledWith(expect.anything(), 10);
    expect(mocks.deleteExpiredTelemetryBlobs).toHaveBeenCalledWith(
      [{ projectId: 'p_1', organizationId: 'o_1', retentionDays: 0, cutoffMs: 10 }],
      undefined,
    );
  });

  it('returns a neutral empty result when there are no deleted projects', async () => {
    mocks.deleteExpiredTelemetryBlobs.mockResolvedValue(0);
    mocks.listProjectRetentionTargets.mockResolvedValue([]);

    const result = await runWorkerTelemetryDataRetentionOnce({
      metaDb: {} as never,
      env: {},
      nowMs: 20,
    });

    expect(result).toMatchObject({
      projectsProcessed: 0,
      organizationsProcessed: 0,
      rowsDeleted: { blobs: 0 },
    });
  });
});
