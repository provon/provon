import { D1MeteredUsageLedger } from '@provon/metering-store/usage/d1-metered-usage-ledger';
import { WarehouseUsageRecorder } from '@provon/api/bindings/warehouse-usage-recorder';
import type {
  TelemetryWarehouseAppendRequest,
  TelemetryWarehouseExecutor,
} from '@provon/telemetry-store/warehouse';
import type { UsageFactSink } from '@provon/telemetry-store/usage/usage-fact-sink';
import { createWorkerMeteringDb } from '../../platform/d1/metering-db.js';
import { createWorkerTelemetryWarehouseExecutor } from './executor.js';

/** Adapts the warehouse HTTP executor to the usage-fact sink port. */
export class WorkerUsageFactSink implements UsageFactSink {
  constructor(private readonly executor: TelemetryWarehouseExecutor) {}

  async appendUsageFacts(input: Parameters<UsageFactSink['appendUsageFacts']>[0]): Promise<void> {
    const request: TelemetryWarehouseAppendRequest = {
      organizationId: input.organizationId,
      rows: { usageFacts: input.rows },
      ...(input.sources
        ? {
            sources: input.sources.map((source) => ({
              jobId: source.jobId,
              idempotencyKey: source.idempotencyKey,
              firstRecordIndex: source.firstRecordIndex,
              recordCount: source.recordCount,
            })),
          }
        : {}),
    };
    await this.executor.appendRows(request);
  }
}

export interface WorkerUsageRecorderEnv {
  readonly PROVON_METERING_DB?: D1Database;
  readonly PROVON_TELEMETRY_WAREHOUSE_EXECUTOR?: {
    fetch(request: Request): Promise<Response>;
  };
}

/**
 * Builds the Cloudflare usage recorder: D1 aggregate accumulators plus raw
 * usage-fact rows appended through the telemetry warehouse service binding.
 * The warehouse executor factory normalizes organization ids and routes the
 * request to the correct shard.
 */
export function createWorkerUsageRecorder(env: WorkerUsageRecorderEnv): WarehouseUsageRecorder {
  if (!env.PROVON_METERING_DB) {
    throw new Error('Missing required binding: PROVON_METERING_DB');
  }
  const executor = createWorkerTelemetryWarehouseExecutor(env as never);
  if (!executor) {
    throw new Error('Missing required service binding: PROVON_TELEMETRY_WAREHOUSE_EXECUTOR');
  }
  const aggregateLedger = new D1MeteredUsageLedger(createWorkerMeteringDb(env));
  return new WarehouseUsageRecorder(aggregateLedger, new WorkerUsageFactSink(executor));
}
