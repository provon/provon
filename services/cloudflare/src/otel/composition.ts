import { DrizzleSystemWorkspaceCatalog } from '@provon/meta-store/workspace/workspace-store';
import { createOtlpDeployment, type OtlpDeployment } from '@provon/api/deployments/otlp';
import { createMetaStoreOtlpDeploymentAdapters } from '@provon/api/deployments/otlp-adapters';
import { resolveR2BlobStore } from '../platform/r2/blob-store.js';
import { CloudflareIngestQueue } from '../platform/queues/ingest-queue.js';
import { CloudflareTraceSummaryMaterializationQueue } from '../platform/queues/trace-summary-materialization-queue.js';
import {
  buildIngestExhaustionSink,
  buildSummaryExhaustionSink,
  resolveExhaustionManifestStore,
} from '../telemetry-pipeline/queue-exhaustion/factories.js';
import { CloudflareD1IngestAdmissionStateStore } from '../platform/d1/ingest-admission-state.js';
import { createRequiredD1SqlExecutor } from '../platform/d1/sql-executor.js';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import {
  createWorkerObservabilityServices,
  workerEnabledOtlpSignals,
  workerTraceSummaryMaterializationEnabled,
} from '../telemetry/assembly.js';
import type { OtlpEnv } from '../env.js';
import { loadWorkerConfigFromBindings } from '../config/worker-config.js';
import { createOtlpProtobufDecoders } from '@provon/observability/otlp/protobuf';

const runtimeByEnv = new WeakMap<OtlpEnv, OtlpDeployment>();

export async function getOtlpRuntime(env: OtlpEnv): Promise<OtlpDeployment> {
  const cachedForEnv = runtimeByEnv.get(env);
  if (cachedForEnv) return cachedForEnv;

  const config = loadWorkerConfigFromBindings(env, {
    requireTelemetrySummaryQueueForSummaryReads: true,
  });
  const telemetryBackend = config.telemetryBackend;
  if (!telemetryBackend) {
    throw new Error(
      'Provon worker configuration is invalid: Missing required telemetry backend config',
    );
  }

  const blobStore = resolveR2BlobStore(env);
  const exhaustionManifestStore = resolveExhaustionManifestStore(env);
  const ingestExhaustionSink = buildIngestExhaustionSink(env, exhaustionManifestStore);
  const summaryExhaustionSink = buildSummaryExhaustionSink(env, exhaustionManifestStore);
  const metaSql = createRequiredD1SqlExecutor(env);
  const metaDb = createWorkerMetaDb(env);
  const runtime = createOtlpDeployment({
    deploymentTarget: 'worker',
    config: {
      version: config.version,
      maxBodyBytes: config.otlp.maxBodyBytes,
    },
    metaDb,
    metaSql,
    adapters: createMetaStoreOtlpDeploymentAdapters({
      createObservabilityServices: () =>
        createWorkerObservabilityServices(telemetryBackend, env, {
          metaDb,
          projectOrganizations: new DrizzleSystemWorkspaceCatalog(metaDb),
        }),
      createIngestQueue: () =>
        env.PROVON_INGEST_QUEUE
          ? new CloudflareIngestQueue({
              binding: env.PROVON_INGEST_QUEUE,
              admissionState: new CloudflareD1IngestAdmissionStateStore(
                env.PROVON_META_DB!,
                new DrizzleSystemWorkspaceCatalog(metaDb),
              ),
              maxPendingJobs: config.otlp.maxPendingJobs,
              ...(env.PROVON_INGEST_DLQ ? { deadLetterBinding: env.PROVON_INGEST_DLQ } : {}),
              ...(ingestExhaustionSink ? { exhaustionSink: ingestExhaustionSink } : {}),
            })
          : undefined,
      createTraceSummaryMaterializationQueue: () =>
        workerTraceSummaryMaterializationEnabled(env) && env.PROVON_TELEMETRY_SUMMARY_QUEUE
          ? new CloudflareTraceSummaryMaterializationQueue({
              binding: env.PROVON_TELEMETRY_SUMMARY_QUEUE,
              ...(summaryExhaustionSink ? { exhaustionSink: summaryExhaustionSink } : {}),
            })
          : undefined,
    }),
    ...(blobStore ? { blobStore } : {}),
    enabledOtlpSignals: workerEnabledOtlpSignals(env),
    otlpProtobufDecoders: createOtlpProtobufDecoders(),
  });

  runtimeByEnv.set(env, runtime);
  return runtime;
}
