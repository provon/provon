import type { BlobStore } from '@provon/observability/blob-store';
import type { DiagnosticTaskDispatcher } from './tasks.js';
import type { DiagnosticModelReadinessResolver } from '@provon/api/diagnostics/model-readiness';
import type { DiagnosticRunRecorder } from './run-record.js';
import { DiagnosticMeteringRecorder } from './metering.js';
import type { WarehouseUsageRecorder } from '../bindings/warehouse-usage-recorder.js';
import type { FindingStore } from '@provon/diagnostics/findings/store';
import type { DiagnosticRuleStore } from '@provon/diagnostics/rules/store';
import type { RuleStore } from '@provon/rules';
import { collectGuardrailOwnedTraceIds } from '../rules/guardrail-finding-recorder.js';
import { DiagnosticRuleService, type DiagnosisCreditsGate } from './diagnostic-rule-service.js';
import {
  diagnoseConversation,
  type ConversationDiagnose,
} from '@provon/diagnostics/conversation-diagnosis';
import { createReviewCache } from '@provon/diagnostics/conversation-diagnosis/cache';
import { builtinDiagnosticCatalog } from '@provon/diagnostics/detectors/catalog';
import type { DetectorEnvironment } from '@provon/diagnostics/detectors/types';
import type { DiagnosticBackfillStore } from '@provon/diagnostics/rules/backfills';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';
import {
  BlobConversationEvidenceSnapshotRepository,
  ConversationEvidenceSnapshotMaterializer,
} from '@provon/observability/conversation/evidence-snapshot';
import type { TraceStore } from '@provon/observability/trace/store';
import { TraceStoreDiagnosticRunRecorder } from './telemetry.js';
import { ModelSignalReviewer } from './model-signal-reviewer.js';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';

const DEFAULT_DIAGNOSTIC_REVIEW_MODEL = 'auto';

export interface DiagnosticsStores {
  diagnosticBackfillStore?: DiagnosticBackfillStore;
  findingStore?: FindingStore;
  diagnosticRuleStore?: DiagnosticRuleStore;
  ruleStore?: RuleStore;
}

export interface CreateDiagnosticsServicesOptions {
  traceStore: TraceStore;
  usageRecorder?: WarehouseUsageRecorder;
  analysisStores: DiagnosticsStores;
  projectOrganizations: ProjectOrganizationResolver;
  conversationEvidenceQueryService?: ConversationEvidenceQueryService;
  jobDispatcher?: DiagnosticTaskDispatcher;
  blobStore?: BlobStore;
  modelInvoker?: GatewayModelClient;
  modelReadiness?: DiagnosticModelReadinessResolver;
  inactivityDelayMs?: number;
  /**
   * Detector environment override. When supplied, outcome-status mappings and
   * other tool-behavior extensions are injected at this composition root
   * rather than relying on the diagnostics package's fail-closed defaults.
   */
  detectorEnvironment?: DetectorEnvironment;
  /**
   * Optional pre-enqueue admission gate for diagnosis runs. Community hosts pass
   * nothing (all diagnosis work admitted); a private deployment composition can
   * inject a capacity gate here. The gate type itself lives in the diagnostics
   * domain and stays commercial-agnostic.
   */
  diagnosisCreditsGate?: DiagnosisCreditsGate;
}

export interface DiagnosticsServices {
  runTelemetry: DiagnosticRunRecorder;
  diagnosticRuleService?: DiagnosticRuleService;
}

export function createDiagnosticsServices(
  opts: CreateDiagnosticsServicesOptions,
): DiagnosticsServices {
  const creditsGate = opts.diagnosisCreditsGate;
  const recorders: DiagnosticRunRecorder[] = [new TraceStoreDiagnosticRunRecorder(opts.traceStore)];
  if (opts.usageRecorder) {
    recorders.push(new DiagnosticMeteringRecorder(opts.usageRecorder, opts.projectOrganizations));
  }
  const runTelemetry: DiagnosticRunRecorder = {
    record: async (input) => {
      await Promise.all(recorders.map((recorder) => recorder.record(input)));
    },
  };
  const conversationEvidenceSnapshots =
    opts.conversationEvidenceQueryService && opts.blobStore
      ? new ConversationEvidenceSnapshotMaterializer({
          queryService: opts.conversationEvidenceQueryService,
          repository: new BlobConversationEvidenceSnapshotRepository(opts.blobStore),
        })
      : undefined;
  const signalReviewer = opts.modelInvoker
    ? new ModelSignalReviewer({
        modelInvoker: opts.modelInvoker,
        ...(opts.modelReadiness ? { modelReadiness: opts.modelReadiness } : {}),
        defaultModel: DEFAULT_DIAGNOSTIC_REVIEW_MODEL,
        projectOrganizations: opts.projectOrganizations,
      })
    : undefined;
  // One shared review cache for the process: identical inputs across rule
  // diagnosis reuse a single model review.
  const reviewCache = createReviewCache();
  const conversationDiagnose: ConversationDiagnose<string> | undefined =
    opts.conversationEvidenceQueryService
      ? (diagnoseInput, projectId) =>
          diagnoseConversation(
            diagnoseInput,
            {
              catalog: builtinDiagnosticCatalog,
              reviewer: signalReviewer ?? null,
              reviewCache,
              ...(opts.detectorEnvironment ? { env: opts.detectorEnvironment } : {}),
            },
            projectId,
          )
      : undefined;
  const diagnosticRuleService =
    opts.analysisStores.diagnosticRuleStore &&
    opts.analysisStores.findingStore &&
    conversationDiagnose &&
    opts.conversationEvidenceQueryService &&
    opts.jobDispatcher
      ? new DiagnosticRuleService({
          store: opts.analysisStores.diagnosticRuleStore,
          findingStore: opts.analysisStores.findingStore,
          diagnose: conversationDiagnose,
          conversationEvidence: opts.conversationEvidenceQueryService,
          ...(conversationEvidenceSnapshots
            ? { evidenceSnapshots: conversationEvidenceSnapshots }
            : {}),
          jobDispatcher: opts.jobDispatcher,
          runTelemetry,
          ...(creditsGate ? { creditsGate } : {}),
          ...(opts.analysisStores.diagnosticBackfillStore
            ? { backfillStore: opts.analysisStores.diagnosticBackfillStore }
            : {}),
          ...(opts.inactivityDelayMs !== undefined
            ? { inactivityDelayMs: opts.inactivityDelayMs }
            : {}),
          // When the unified rule store is available, let the diagnostic
          // pipeline back off from traces a finding-owned guardrail Rule owns.
          ...(opts.analysisStores.ruleStore
            ? {
                guardrailTraceOwnership: (projectId: string, traceIds: readonly string[]) =>
                  collectGuardrailOwnedTraceIds({
                    ruleStore: opts.analysisStores.ruleStore!,
                    spanReader: opts.traceStore,
                    projectId,
                    traceIds,
                  }),
              }
            : {}),
        })
      : undefined;

  return {
    runTelemetry,
    ...(diagnosticRuleService ? { diagnosticRuleService } : {}),
  };
}
