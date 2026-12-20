import {
  TelemetryMeteringRecorder,
  type TelemetryIngestMetering,
} from '@provon/api/bindings/telemetry-metering';
import { createWorkerUsageRecorder } from '../telemetry/warehouse/usage-sink.js';
import { DrizzleSystemWorkspaceCatalog } from '@provon/meta-store/workspace/workspace-store';
import {
  memoizeProjectActivation,
  type ProjectActivationStore,
} from '@provon/tenancy/workspace-store';
import { createDiagnosticsEnqueuers } from '@provon/api/diagnostics/enqueuers';
import type { DiagnosticRuleEnqueuer } from '@provon/api/diagnostics/diagnostic-rule-service';
import { GuardrailFindingRecorder } from '@provon/api/rules/guardrail-finding-recorder';
import { MemoryService } from '@provon/api/memory/memory-service';
import { MemoryExtractionExecutor } from '@provon/api/memory/memory-extraction';
import {
  MemoryExtractionRecorderImpl,
  TraceConversationEvidenceReader,
} from '@provon/api/memory/memory-extraction-recorder';
import { GatewayMemoryModel } from '@provon/api/memory/gateway-memory-model';
import { TraceStoreMemoryExtractionSpanSink } from '@provon/api/memory/memory-extraction-span';
import { DrizzleMemoryStore } from '@provon/meta-store/memory/memory-store';
import { CloudflareGatewayRuntimeClient } from '../platform/gateway-client.js';
import type { IngestQueue } from '@provon/observability/ingest/queue';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import {
  createOtlpProtobufDecoders,
  type OtlpProtobufDecoders,
} from '@provon/observability/otlp/protobuf';
import type { TelemetrySummaryQueryService } from '@provon/observability/trace-summary/query-service';
import {
  isTraceSummaryMaterializer,
  type TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';
import type { TraceStore } from '@provon/observability/trace/store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import {
  telemetryOrgTables,
  type TelemetryOrgTableNames,
} from '@provon/telemetry-store/schema/org-tables';
import {
  cacheProjectOrganizationResolutions,
  type ProjectOrganizationResolver,
} from '@provon/telemetry-store/tenant/tenant-telemetry';
import { createTraceSummaryProjector } from '@provon/telemetry-store/traces/append-only-trace-summary-projector';
import { createRequiredD1SqlExecutor } from '../platform/d1/sql-executor.js';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import type { TelemetryPipelineEnv } from '../env.js';
import { createWorkerRuntimeAdapters } from '../platform/runtime-adapters.js';
import { loadWorkerConfigFromBindings } from '../config/worker-config.js';
import {
  createWorkerObservabilityServices,
  missingSourceTableAsEmptyExecutor,
} from '../telemetry/assembly.js';
import { createTraceSummaryAppender } from '@provon/telemetry-store/append-only/stores';
import { createWorkerBasinSqlExecutor } from '../telemetry/query/basin-sql-executor.js';
import { telemetryMutationTrackingExecutorOptions } from '../telemetry/retention/mutation-tracking.js';
import type { TraceSummaryMaterialization } from '@provon/telemetry-store/traces/append-only-trace-summary-materialization';
import { createWorkerTelemetryWarehouseExecutor } from '../telemetry/warehouse/executor.js';
import { CloudflareConversationDiagnosticTasks } from '../platform/diagnostic-tasks.js';
import type { CloudflareIngestExhaustionSink } from '../platform/queues/ingest-queue.js';
import type { CloudflareSummaryExhaustionSink } from '../platform/queues/trace-summary-materialization-queue.js';
import {
  buildIngestExhaustionSink,
  buildSummaryExhaustionSink,
  resolveExhaustionManifestStore,
} from './queue-exhaustion/factories.js';
import { resolveRegisteredIngestMetering } from './metering-registry.js';

export interface TelemetryPipelineRuntime {
  /**
   * Unified post-save telemetry fact recorder. Both external OTel ingest and the
   * Gateway capture path share this seam: the caller classifies the trusted
   * producer (`otlp_ingest` / `gateway_capture` / `platform_internal`) and the
   * recorder keeps `platform_internal` free. Fail-closed for billable producers:
   * a ledger error propagates so the queue retries rather than dropping a fact.
   */
  telemetryMetering: TelemetryIngestMetering;
  stores: {
    traceStore?: TraceStore;
    logStore?: LogStore;
    metricStore?: MetricStore;
    summaryQueryService?: TelemetrySummaryQueryService;
    projectActivationStore?: ProjectActivationStore;
  };
  ingestQueue?: IngestQueue;
  otlpProtobufDecoders?: OtlpProtobufDecoders;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  traceSummaryMaterialization?: TraceSummaryMaterialization;
  diagnosticRuleEnqueuer?: DiagnosticRuleEnqueuer;
  guardrailFindingRecorder?: Pick<GuardrailFindingRecorder, 'recordTraces'>;
  memoryExtractionRecorder?: {
    recordTraces(projectId: string, traceIds: readonly string[]): Promise<void>;
  };
  conversationDiagnosticTasks: CloudflareConversationDiagnosticTasks;
}

/**
 * Resolve external OTel ingest metering. A registered commercial adapter wins
 * and owns the wallet debit; the neutral default commits D1 aggregate rows and
 * appends raw usage facts to the warehouse.
 */
function resolveIngestMetering(env: TelemetryPipelineEnv): TelemetryIngestMetering {
  return (
    resolveRegisteredIngestMetering(env) ??
    new TelemetryMeteringRecorder(createWorkerUsageRecorder(env))
  );
}

const runtimeByEnv = new WeakMap<TelemetryPipelineEnv, TelemetryPipelineRuntime>();

export async function getTelemetryPipelineRuntime(
  env: TelemetryPipelineEnv,
): Promise<TelemetryPipelineRuntime> {
  const cachedForEnv = runtimeByEnv.get(env);
  if (cachedForEnv) return cachedForEnv;
  const config = loadWorkerConfigFromBindings(env, {
    requireTelemetrySummaryQueueForSummaryReads: true,
  });
  const telemetryBackend = config.telemetryBackend;
  if (!telemetryBackend) {
    throw new Error(
      'Provon telemetry pipeline configuration is invalid: Missing required telemetry backend config',
    );
  }
  if (!env.PROVON_DIAGNOSTICS_COORDINATOR) {
    throw new Error(
      'Provon telemetry pipeline configuration is invalid: Missing PROVON_DIAGNOSTICS_COORDINATOR binding',
    );
  }
  const metaDb = createWorkerMetaDb(env);
  // One project -> organization cache per isolate runtime, shared by stores,
  // summary materialization and query services: an ingest tick touching one
  // project resolves its organization at most once.
  const projectOrganizations = cacheProjectOrganizationResolutions(
    new DrizzleSystemWorkspaceCatalog(metaDb),
  );
  const observability = createWorkerObservabilityServices(telemetryBackend, env, {
    metaDb,
    projectOrganizations,
  });
  const traceStoreCanMaterializeSummaries = isTraceSummaryMaterializer(observability.traceStore);
  const traceSummaryMaterialization = pipelineTraceSummaryMaterialization(
    telemetryBackend,
    env,
    metaDb,
    projectOrganizations,
  );
  const canMaterializeTraceSummaries =
    traceStoreCanMaterializeSummaries || Boolean(traceSummaryMaterialization);
  // Customer telemetry is metered at successful ingestion, not from arbitrary
  // stored spans. The pipeline still never invokes a model or writes findings.
  // Every terminal failure first writes the durable R2 manifest; the deployed
  // DLQ binding, when present, only sends a best-effort notification afterwards.
  const exhaustionManifestStore = resolveExhaustionManifestStore(env);
  const ingestExhaustionSink: CloudflareIngestExhaustionSink | undefined =
    buildIngestExhaustionSink(env, exhaustionManifestStore);
  const summaryExhaustionSink: CloudflareSummaryExhaustionSink | undefined =
    buildSummaryExhaustionSink(env, exhaustionManifestStore);
  const adapters = createWorkerRuntimeAdapters(env, {
    telemetryBackend,
    otlpMaxPendingJobs: config.otlp.maxPendingJobs,
    enableTraceSummaryMaterializationQueue: canMaterializeTraceSummaries,
    ...(ingestExhaustionSink ? { ingestExhaustionSink } : {}),
    ...(summaryExhaustionSink ? { summaryExhaustionSink } : {}),
  });
  const analysisStores = adapters.createAnalysisStores({
    metaDb,
    traceStore: observability.traceStore,
    logStore: observability.logStore,
    metricStore: observability.metricStore,
    summaryQueryService: observability.summaryQueryService,
  });
  const traceSummaryMaterializationQueue = canMaterializeTraceSummaries
    ? adapters.createTraceSummaryMaterializationQueue?.({
        metaDb,
        metaSql: createRequiredD1SqlExecutor(
          env,
          'Provon telemetry pipeline configuration is invalid',
        ),
      })
    : undefined;
  // Runtime is cached per isolate, so the memoization set lives for the
  // isolate and hot ingest issues one activation UPDATE per project.
  const projectActivationStoreBase = asProjectActivationStore(analysisStores.actorWorkspaceStore);
  const projectActivationStore = projectActivationStoreBase
    ? memoizeProjectActivation(projectActivationStoreBase)
    : undefined;
  const conversationDiagnosticTasks = new CloudflareConversationDiagnosticTasks(
    env.PROVON_DIAGNOSTICS_COORDINATOR,
  );
  const enqueuers = createDiagnosticsEnqueuers({
    analysisStores,
    conversationEvidenceQueryService: observability.conversationEvidenceQueryService,
    jobDispatcher: conversationDiagnosticTasks,
  });
  const guardrailFindingRecorder =
    analysisStores.ruleStore && analysisStores.findingStore
      ? new GuardrailFindingRecorder({
          ruleStore: analysisStores.ruleStore,
          findingStore: analysisStores.findingStore,
          spanReader: observability.traceStore,
        })
      : undefined;
  const memoryEvidence = observability.conversationEvidenceQueryService;
  const memoryExtractionRecorder =
    analysisStores.ruleStore && memoryEvidence && env.PROVON_GATEWAY_RUNTIME
      ? new MemoryExtractionRecorderImpl(
          memoryEvidence,
          new MemoryExtractionExecutor({
            ruleStore: analysisStores.ruleStore,
            memoryService: new MemoryService(new DrizzleMemoryStore(metaDb)),
            evidence: new TraceConversationEvidenceReader(memoryEvidence),
            model: new GatewayMemoryModel({
              modelClient: new CloudflareGatewayRuntimeClient(env.PROVON_GATEWAY_RUNTIME),
              projectOrganizations,
            }),
          }),
          {
            spanSink: new TraceStoreMemoryExtractionSpanSink(observability.traceStore),
          },
        )
      : undefined;

  const runtime: TelemetryPipelineRuntime = {
    telemetryMetering: resolveIngestMetering(env),
    stores: {
      traceStore: observability.traceStore,
      logStore: observability.logStore,
      metricStore: observability.metricStore,
      summaryQueryService: observability.summaryQueryService,
      ...(projectActivationStore ? { projectActivationStore } : {}),
    },
    ...(adapters.createIngestQueue ? { ingestQueue: adapters.createIngestQueue({ metaDb }) } : {}),
    otlpProtobufDecoders: createOtlpProtobufDecoders(),
    ...(traceSummaryMaterializationQueue ? { traceSummaryMaterializationQueue } : {}),
    ...(traceSummaryMaterialization ? { traceSummaryMaterialization } : {}),
    ...(enqueuers.diagnosticRuleEnqueuer
      ? { diagnosticRuleEnqueuer: enqueuers.diagnosticRuleEnqueuer }
      : {}),
    ...(guardrailFindingRecorder ? { guardrailFindingRecorder } : {}),
    ...(memoryExtractionRecorder ? { memoryExtractionRecorder } : {}),
    conversationDiagnosticTasks,
  };
  runtimeByEnv.set(env, runtime);
  return runtime;
}

function pipelineTraceSummaryMaterialization(
  telemetryBackend: PipelineTelemetryBackend,
  env: TelemetryPipelineEnv,
  metaDb: MetaDb,
  projectOrganizations: ProjectOrganizationResolver,
): TraceSummaryMaterialization | undefined {
  const writeExecutor = createWorkerTelemetryWarehouseExecutor(
    env,
    telemetryMutationTrackingExecutorOptions(metaDb),
  );
  if (!writeExecutor) return undefined;
  const readExecutor = createWorkerBasinSqlExecutor(telemetryBackend);
  const tableNames = pipelineTelemetryOrgTableNames(telemetryBackend, env);
  const appender = createTraceSummaryAppender(writeExecutor, projectOrganizations);
  return {
    appender,
    projector: {
      async projectTraceSummaries(projectId, targets) {
        const tables = telemetryOrgTables(
          await projectOrganizations.resolveOrganizationId(projectId),
          tableNames,
        );
        const projector = createTraceSummaryProjector({
          executor: missingSourceTableAsEmptyExecutor(readExecutor, tables.traceSummariesTable),
          tableShape: 'append-only',
          spansTable: tables.spansTable,
          traceSummariesTable: tables.traceSummariesTable,
        });
        return projector.projectTraceSummaries(projectId, targets);
      },
    },
  };
}

type PipelineTelemetryBackend = NonNullable<
  ReturnType<typeof loadWorkerConfigFromBindings>['telemetryBackend']
>;

function pipelineTelemetryOrgTableNames(
  telemetryBackend: Extract<PipelineTelemetryBackend, { kind: 'cloudflare-basin-sql' }>,
  env: TelemetryPipelineEnv,
): TelemetryOrgTableNames {
  return {
    spansTable: telemetryBackend.spansTable,
    logsTable: telemetryBackend.logsTable,
    metricsTable: telemetryBackend.metricsTable,
    traceSummariesTable: stringBinding(env.PROVON_TELEMETRY_TRACE_SUMMARIES_TABLE),
  };
}

function stringBinding(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asProjectActivationStore(value: unknown): ProjectActivationStore | undefined {
  if (
    value &&
    typeof value === 'object' &&
    'markProjectActivated' in value &&
    typeof value.markProjectActivated === 'function'
  ) {
    return value as ProjectActivationStore;
  }
  return undefined;
}
