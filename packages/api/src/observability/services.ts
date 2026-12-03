import type { BlobStore } from '@provon/observability/blob-store';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import type { IngestQueue } from '@provon/observability/ingest/queue';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import type { ObservabilityServices } from '../host-adapters/observability-adapters.js';
import type { ApiAssemblyAdapters } from '../host-adapters/assembly-adapters.js';
import type { MetaDatabase } from '../host-adapters/meta-database.js';

export interface ObservabilityAssemblyOptions {
  metaDb: MetaDatabase;
  metaSql: SqlExecutor;
  adapters: Pick<
    ApiAssemblyAdapters,
    'createObservabilityServices' | 'createIngestQueue' | 'createTraceSummaryMaterializationQueue'
  >;
  blobStore?: BlobStore;
}

export interface ObservabilityAssembly {
  services: ObservabilityServices;
  ingestQueue?: IngestQueue;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
}

export function createObservabilityAssembly(
  opts: ObservabilityAssemblyOptions,
): ObservabilityAssembly {
  const services = opts.adapters.createObservabilityServices({
    metaDb: opts.metaDb,
    ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
  });
  const ingestQueue = opts.adapters.createIngestQueue?.({ metaDb: opts.metaDb });
  const traceSummaryMaterializationQueue = opts.adapters.createTraceSummaryMaterializationQueue?.({
    metaDb: opts.metaDb,
    metaSql: opts.metaSql,
  });

  return {
    services,
    ...(ingestQueue ? { ingestQueue } : {}),
    ...(traceSummaryMaterializationQueue ? { traceSummaryMaterializationQueue } : {}),
  };
}
