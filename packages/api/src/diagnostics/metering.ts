/** Records performed diagnosis as neutral usage facts; commercial accounting stays private. */
import type {
  DiagnosticRunRecorder,
  DiagnosticRunRecord,
} from '@provon/api/diagnostics/run-record';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';
import type { WarehouseUsageRecorder } from '../bindings/warehouse-usage-recorder.js';

export class DiagnosticMeteringRecorder implements DiagnosticRunRecorder {
  constructor(
    private readonly usage: WarehouseUsageRecorder,
    private readonly projectOrganizations: ProjectOrganizationResolver,
  ) {}

  async record(input: DiagnosticRunRecord): Promise<void> {
    if (!input.analysisPerformed) return;
    const organizationId = await this.projectOrganizations.resolveOrganizationId(
      input.job.projectId,
    );
    await this.usage.commit({
      facts: [
        {
          organizationId,
          projectId: input.job.projectId,
          meter: 'diagnosis_runs',
          meteredObjectId: input.job.id,
          usageUnits: 1,
          occurredAt: input.finishedAt,
        },
      ],
    });
  }
}
