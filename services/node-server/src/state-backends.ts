import type { Client } from '@libsql/client';
import { InMemoryKeyedActorNamespace } from './platform/in-memory/keyed-actor-namespace.js';
import type { GatewayUsageRuntimeStateStore } from '@provon/gateway/usage/limits';
import {
  ActorGatewayTargetStateStore,
  GatewayTargetStateActor,
  InMemoryGatewayTargetStateStore,
  type GatewayTargetStateStore,
} from '@provon/gateway/routing/target-state';
import type { IngestQueue } from '@provon/observability/ingest/queue';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import { LibsqlDiagnosticsQueue } from './platform/libsql/queues/diagnostics.js';
import { LibsqlGatewayTelemetryQueue } from './platform/libsql/queues/gateway-telemetry.js';
import { LibsqlIngestQueue } from './platform/libsql/queues/ingest.js';
import { LibsqlTraceSummaryQueue } from './platform/libsql/queues/trace-summary.js';
import { LibsqlGatewayUsageStateStore } from './platform/libsql/gateway/usage-state-store.js';

export interface StateBackends {
  createIngestQueue(): IngestQueue;
  createTraceSummaryMaterializationQueue(): TraceSummaryMaterializationQueue;
  createGatewayTelemetryQueue(): LibsqlGatewayTelemetryQueue;
  readonly conversationDiagnosticTasks: LibsqlDiagnosticsQueue;
  readonly gatewayUsageRuntimeState: GatewayUsageRuntimeStateStore;
  readonly gatewayTargetStateStore: GatewayTargetStateStore;
}

/**
 * Each client is named after the database it opens, so a store can only be
 * wired to the database that owns its data. Passing one generic client here is
 * what previously let queue work land on the control plane's writer.
 */
interface CreateStateBackendsOptions {
  /** Background job queues. */
  jobsClient: Client;
  /** Gateway rate-limit windows and reservations. */
  gatewayClient: Client;
  ingestMaxPendingJobs: number;
}

export function createStateBackends(opts: CreateStateBackendsOptions): StateBackends {
  const jobsClient = opts.jobsClient;
  return {
    createIngestQueue: () =>
      new LibsqlIngestQueue({
        client: jobsClient,
        maxPendingJobs: opts.ingestMaxPendingJobs,
      }),
    createTraceSummaryMaterializationQueue: () =>
      new LibsqlTraceSummaryQueue({ client: jobsClient }),
    createGatewayTelemetryQueue: () => new LibsqlGatewayTelemetryQueue({ client: jobsClient }),
    conversationDiagnosticTasks: new LibsqlDiagnosticsQueue({
      client: jobsClient,
    }),
    gatewayUsageRuntimeState: new LibsqlGatewayUsageStateStore(opts.gatewayClient),
    gatewayTargetStateStore: new ActorGatewayTargetStateStore(
      new InMemoryKeyedActorNamespace(
        () => new GatewayTargetStateActor(new InMemoryGatewayTargetStateStore()),
      ),
    ),
  };
}
