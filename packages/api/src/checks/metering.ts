/** Records performed check as neutral usage facts; commercial accounting stays private. */
import type { CheckRunRecorder, CheckRunRecord } from '@provon/api/checks/run-record';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';
import type { WarehouseUsageRecorder } from '../bindings/warehouse-usage-recorder.js';

export class CheckMeteringRecorder implements CheckRunRecorder {
  constructor(
    private readonly usage: WarehouseUsageRecorder,
    private readonly projectOrganizations: ProjectOrganizationResolver,
  ) {}

  async record(input: CheckRunRecord): Promise<void> {
    if (!input.analysisPerformed) return;
    const organizationId = await this.projectOrganizations.resolveOrganizationId(
      input.job.projectId,
    );
    await this.usage.commit({
      facts: [
        {
          organizationId,
          projectId: input.job.projectId,
          meter: 'check_runs',
          meteredObjectId: input.job.id,
          usageUnits: 1,
          occurredAt: input.finishedAt,
        },
      ],
    });
  }
}
