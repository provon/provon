import type { AuthResolver } from '@provon/auth/resolver';
import type { IngestQueue, IngestSignal } from '@provon/observability/ingest/queue';
import type { OtlpProtobufDecoders } from '@provon/observability/otlp/protobuf';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import type { BlobStore } from '@provon/observability/blob-store';
import { createOtlpRoute } from '../observability/otlp-route.js';
import { createApiRuntime, type ApiRuntime } from '../http/hono/runtime.js';
import { createBaseApp } from '../http/hono/app.js';
import type { MetaDatabase } from '../host-adapters/meta-database.js';
import type {
  MetaDbFactoryInput,
  ObservabilityFactoryInput,
  StandaloneObservabilityServices,
} from '../host-adapters/observability-adapters.js';

/**
 * OTLP ingest as deployed by `services/cloudflare`
 * (`wrangler.otel.toml` -> `src/otel/entry.ts`).
 *
 * A separate Worker from the API, which is why the worker deployment rejects
 * the `otlp` route module outright. On Node there is no equivalent file: that
 * deployment is a single process and mounts ingest via the `otlp` module.
 */
export interface OtlpDeploymentAdapters {
  createAuthResolver?(input: MetaDbFactoryInput): AuthResolver | undefined;
  createObservabilityServices(input: ObservabilityFactoryInput): StandaloneObservabilityServices;
  createIngestQueue?(input: MetaDbFactoryInput): IngestQueue | undefined;
  createTraceSummaryMaterializationQueue?(input: {
    metaDb: MetaDatabase;
    metaSql: SqlExecutor;
  }): TraceSummaryMaterializationQueue | undefined;
}

export interface OtlpDeploymentOptions {
  deploymentTarget: string;
  config: {
    readonly version: string;
    readonly maxBodyBytes: number;
  };
  metaDb: MetaDatabase;
  metaSql: SqlExecutor;
  adapters: OtlpDeploymentAdapters;
  blobStore?: BlobStore;
  enabledOtlpSignals?: readonly IngestSignal[];
  otlpProtobufDecoders?: OtlpProtobufDecoders;
}

export interface OtlpDeployment extends ApiRuntime {
  authResolver?: AuthResolver;
  observability: StandaloneObservabilityServices & { blobStore?: BlobStore };
  ingestQueue?: IngestQueue;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
}

export function createOtlpDeployment(opts: OtlpDeploymentOptions): OtlpDeployment {
  const observability = opts.adapters.createObservabilityServices({
    metaDb: opts.metaDb,
    ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
  });
  const authResolver = opts.adapters.createAuthResolver?.({ metaDb: opts.metaDb });
  const ingestQueue = opts.adapters.createIngestQueue?.({ metaDb: opts.metaDb });
  if (!opts.blobStore) {
    throw new Error('OTLP deployment requires blob storage');
  }
  if (!ingestQueue) {
    throw new Error('OTLP deployment requires an ingest queue');
  }
  const traceSummaryMaterializationQueue = opts.adapters.createTraceSummaryMaterializationQueue?.({
    metaDb: opts.metaDb,
    metaSql: opts.metaSql,
  });

  const app = createBaseApp({
    deploymentTarget: opts.deploymentTarget,
    version: opts.config.version,
  });
  app.route(
    '/',
    createOtlpRoute({
      ...(authResolver ? { authResolver } : {}),
      maxBodyBytes: opts.config.maxBodyBytes,
      blobStore: opts.blobStore,
      ingestQueue,
      ...(opts.enabledOtlpSignals ? { enabledSignals: opts.enabledOtlpSignals } : {}),
      ...(opts.otlpProtobufDecoders ? { otlpProtobufDecoders: opts.otlpProtobufDecoders } : {}),
    }),
  );
  const runtime = createApiRuntime({ app });

  return {
    ...runtime,
    ...(authResolver ? { authResolver } : {}),
    observability: {
      ...observability,
      ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
    },
    ...(ingestQueue ? { ingestQueue } : {}),
    ...(traceSummaryMaterializationQueue ? { traceSummaryMaterializationQueue } : {}),
  };
}
