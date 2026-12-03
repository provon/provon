import { DiagnosticRuleEnqueuer, type DiagnosisCreditsGate } from './diagnostic-rule-service.js';
import type { DiagnosticsStores } from './services.js';
import type { DiagnosticTaskDispatcher } from './tasks.js';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';

/**
 * Enqueue/scheduling entry points for producers that only need to dispatch analysis
 * jobs once evidence becomes visible (e.g. the telemetry pipeline after trace
 * summaries materialize).
 *
 * Deliberately excludes every execution-only dependency: no model invoker, no
 * diagnosis metering recorder, no finding writer, no gateway model readiness resolver.
 * Execution lives in createDiagnosticsServices in services.ts; producers do not invoke models.
 */
export interface DiagnosticsEnqueuers {
  diagnosticRuleEnqueuer?: DiagnosticRuleEnqueuer;
}

export interface CreateDiagnosticsEnqueuersOptions {
  analysisStores: DiagnosticsStores;
  conversationEvidenceQueryService?: ConversationEvidenceQueryService;
  jobDispatcher?: DiagnosticTaskDispatcher;
  inactivityDelayMs?: number;
  analysisRunHistory?: import('@provon/observability/analysis/run-history').AnalysisRunHistory;
  diagnosisCreditsGate?: DiagnosisCreditsGate;
}

export function createDiagnosticsEnqueuers(
  opts: CreateDiagnosticsEnqueuersOptions,
): DiagnosticsEnqueuers {
  const diagnosticRuleEnqueuer =
    opts.analysisStores.diagnosticRuleStore &&
    opts.conversationEvidenceQueryService &&
    opts.jobDispatcher
      ? new DiagnosticRuleEnqueuer({
          store: opts.analysisStores.diagnosticRuleStore,
          analysisRunHistory: opts.analysisRunHistory,
          findingQueryStore: opts.analysisStores.findingStore,
          creditsGate: opts.diagnosisCreditsGate,
          conversationEvidence: opts.conversationEvidenceQueryService,
          jobDispatcher: opts.jobDispatcher,
          ...(opts.analysisStores.diagnosticBackfillStore
            ? { backfillStore: opts.analysisStores.diagnosticBackfillStore }
            : {}),
          ...(opts.inactivityDelayMs !== undefined
            ? { inactivityDelayMs: opts.inactivityDelayMs }
            : {}),
        })
      : undefined;

  return {
    ...(diagnosticRuleEnqueuer ? { diagnosticRuleEnqueuer } : {}),
  };
}
