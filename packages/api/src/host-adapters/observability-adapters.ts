import type { GuardrailQueryService } from '@provon/observability/guardrails/query-service';
import type { TelemetryUsageQueryService } from '@provon/telemetry-store/usage/telemetry-usage';
import type { BlobStore } from '@provon/observability/blob-store';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';
import type { AnalysisRunHistory } from '@provon/observability/analysis/run-history';
import type { DashboardQueryService } from '@provon/observability/dashboards/query-service';
import type { IngestQueue } from '@provon/observability/ingest/queue';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import type { TelemetrySummaryQueryService } from '@provon/observability/trace-summary/query-service';
import type { TraceStore } from '@provon/observability/trace/store';
import type { MetaDatabase } from './meta-database.js';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';

/**
 * Observability collaborators a deployment supplies to the API.
 *
 * Thin single-purpose deployments (the Cloudflare Worker OTLP and Gateway entry
 * points) only wire the query side, so they consume the derived
 * {@link StandaloneObservabilityServices} rather than a parallel declaration.
 */
export interface ObservabilityServices {
  traceStore: TraceStore;
  logStore: LogStore;
  metricStore: MetricStore;
  summaryQueryService: TelemetrySummaryQueryService & GuardrailQueryService;
  dashboardQueryService: DashboardQueryService;
  telemetryUsageQueryService?: TelemetryUsageQueryService;
  /**
   * Tenant-routed conversation evidence queries for diagnosis.
   * Optional so deployments that have not wired telemetry still serve persisted
   * Findings while diagnosis execution is unavailable.
   */
  conversationEvidenceQueryService?: ConversationEvidenceQueryService;
  /** Analysis run history projected from `conversation_analysis_run` spans. */
  analysisRunHistory?: AnalysisRunHistory;
}

/**
 * The subset of {@link ObservabilityServices} a standalone Worker deployment needs.
 * Diagnosis-only collaborators are excluded because standalone deployments never run analysis.
 */
export type StandaloneObservabilityServices = Omit<
  ObservabilityServices,
  'conversationEvidenceQueryService'
>;

export interface ObservabilityFactoryInput extends MetaDbFactoryInput {
  blobStore?: BlobStore;
}

/** Factory input for adapters that only need the metadata database handle. */
export interface MetaDbFactoryInput {
  metaDb: MetaDatabase;
}

export type IngestQueueFactoryInput = MetaDbFactoryInput;

export interface TraceSummaryMaterializationQueueFactoryInput extends MetaDbFactoryInput {
  metaSql: SqlExecutor;
}

export interface ObservabilityServicesAdapters {
  createObservabilityServices(input: ObservabilityFactoryInput): ObservabilityServices;
  /**
   * Build the durable ingest queue used for the OTLP buffer + worker pipeline.
   * Returning `undefined` falls back to synchronous OTLP ingest for this
   * deployment.
   */
  createIngestQueue?(input: IngestQueueFactoryInput): IngestQueue | undefined;
  createTraceSummaryMaterializationQueue?(
    input: TraceSummaryMaterializationQueueFactoryInput,
  ): TraceSummaryMaterializationQueue | undefined;
}
