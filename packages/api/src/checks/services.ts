import type { BlobStore } from '@provon/observability/blob-store';
import type { CheckTaskDispatcher } from './tasks.js';
import type { CheckModelReadinessResolver } from '@provon/api/checks/model-readiness';
import type { CheckRunRecorder } from './run-record.js';
import { CheckMeteringRecorder } from './metering.js';
import type { WarehouseUsageRecorder } from '../bindings/warehouse-usage-recorder.js';
import type { FindingStore } from '@provon/checks/findings/store';
import type { CheckRuleStore } from '@provon/checks/rules/store';
import type { RuleStore } from '@provon/rules';
import { collectGuardrailOwnedTraceIds } from '../rules/guardrail-finding-recorder.js';
import { CheckRuleService, type CheckCreditsGate } from './check-rule-service.js';
import { checkConversation, type ConversationCheck } from '@provon/checks/conversation-check';
import { createReviewCache } from '@provon/checks/conversation-check/cache';
import { builtinCheckCatalog } from '@provon/checks/detectors/catalog';
import type { DetectorEnvironment } from '@provon/checks/detectors/types';
import type { CheckBackfillStore } from '@provon/checks/rules/backfills';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';
import {
  BlobConversationEvidenceSnapshotRepository,
  ConversationEvidenceSnapshotMaterializer,
} from '@provon/observability/conversation/evidence-snapshot';
import type { TraceStore } from '@provon/observability/trace/store';
import { TraceStoreCheckRunRecorder } from './telemetry.js';
import { ModelSignalReviewer } from './model-signal-reviewer.js';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';

export interface ChecksStores {
  checkBackfillStore?: CheckBackfillStore;
  findingStore?: FindingStore;
  checkRuleStore?: CheckRuleStore;
  ruleStore?: RuleStore;
}

export interface CreateChecksServicesOptions {
  traceStore: TraceStore;
  usageRecorder?: WarehouseUsageRecorder;
  analysisStores: ChecksStores;
  projectOrganizations: ProjectOrganizationResolver;
  conversationEvidenceQueryService?: ConversationEvidenceQueryService;
  jobDispatcher?: CheckTaskDispatcher;
  blobStore?: BlobStore;
  modelInvoker?: GatewayModelClient;
  modelReadiness?: CheckModelReadinessResolver;
  inactivityDelayMs?: number;
  /**
   * Detector environment override. When supplied, outcome-status mappings and
   * other tool-behavior extensions are injected at this composition root
   * rather than relying on the checks package's fail-closed defaults.
   */
  detectorEnvironment?: DetectorEnvironment;
  /**
   * Optional pre-enqueue admission gate for check runs. Community hosts pass
   * nothing (all check work admitted); a private deployment composition can
   * inject a capacity gate here. The gate type itself lives in the checks
   * domain and stays commercial-agnostic.
   */
  checkCreditsGate?: CheckCreditsGate;
}

export interface ChecksServices {
  runTelemetry: CheckRunRecorder;
  checkRuleService?: CheckRuleService;
}

export function createChecksServices(opts: CreateChecksServicesOptions): ChecksServices {
  const creditsGate = opts.checkCreditsGate;
  const recorders: CheckRunRecorder[] = [new TraceStoreCheckRunRecorder(opts.traceStore)];
  if (opts.usageRecorder) {
    recorders.push(new CheckMeteringRecorder(opts.usageRecorder, opts.projectOrganizations));
  }
  const runTelemetry: CheckRunRecorder = {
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
        projectOrganizations: opts.projectOrganizations,
      })
    : undefined;
  // One shared review cache for the process: identical inputs across rule
  // check reuse a single model review.
  const reviewCache = createReviewCache();
  const conversationCheck: ConversationCheck<string> | undefined =
    opts.conversationEvidenceQueryService
      ? (checkInput, projectId) =>
          checkConversation(
            checkInput,
            {
              catalog: builtinCheckCatalog,
              reviewer: signalReviewer ?? null,
              reviewCache,
              ...(opts.detectorEnvironment ? { env: opts.detectorEnvironment } : {}),
            },
            projectId,
          )
      : undefined;
  const checkRuleService =
    opts.analysisStores.checkRuleStore &&
    opts.analysisStores.findingStore &&
    conversationCheck &&
    opts.conversationEvidenceQueryService &&
    opts.jobDispatcher
      ? new CheckRuleService({
          store: opts.analysisStores.checkRuleStore,
          findingStore: opts.analysisStores.findingStore,
          check: conversationCheck,
          conversationEvidence: opts.conversationEvidenceQueryService,
          ...(conversationEvidenceSnapshots
            ? { evidenceSnapshots: conversationEvidenceSnapshots }
            : {}),
          jobDispatcher: opts.jobDispatcher,
          runTelemetry,
          ...(creditsGate ? { creditsGate } : {}),
          ...(opts.analysisStores.checkBackfillStore
            ? { backfillStore: opts.analysisStores.checkBackfillStore }
            : {}),
          ...(opts.inactivityDelayMs !== undefined
            ? { inactivityDelayMs: opts.inactivityDelayMs }
            : {}),
          // When the unified rule store is available, let the check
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
    ...(checkRuleService ? { checkRuleService } : {}),
  };
}
