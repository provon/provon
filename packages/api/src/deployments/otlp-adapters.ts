import { DrizzleProjectApiKeyAuthResolver } from '@provon/meta-store/auth/project-api-key-auth-resolver';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { ProjectApiKeyRequestResolver } from '../auth/project-api-key-request-resolver.js';
import type { OtlpDeploymentAdapters } from './otlp.js';

export interface CreateMetaStoreOtlpDeploymentAdaptersOptions {
  readonly createObservabilityServices: OtlpDeploymentAdapters['createObservabilityServices'];
  readonly createIngestQueue?: OtlpDeploymentAdapters['createIngestQueue'];
  readonly createTraceSummaryMaterializationQueue?: OtlpDeploymentAdapters['createTraceSummaryMaterializationQueue'];
}

export function createMetaStoreOtlpDeploymentAdapters(
  options: CreateMetaStoreOtlpDeploymentAdaptersOptions,
): OtlpDeploymentAdapters {
  return {
    createAuthResolver: ({ metaDb }) =>
      new ProjectApiKeyRequestResolver(new DrizzleProjectApiKeyAuthResolver(metaDb as MetaDb)),
    createObservabilityServices: options.createObservabilityServices,
    ...(options.createIngestQueue ? { createIngestQueue: options.createIngestQueue } : {}),
    ...(options.createTraceSummaryMaterializationQueue
      ? {
          createTraceSummaryMaterializationQueue: options.createTraceSummaryMaterializationQueue,
        }
      : {}),
  };
}
