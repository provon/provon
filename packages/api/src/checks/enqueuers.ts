import { CheckRuleEnqueuer, type CheckCreditsGate } from './check-rule-service.js';
import type { ChecksStores } from './services.js';
import type { CheckTaskDispatcher } from './tasks.js';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';

/**
 * Enqueue/scheduling entry points for producers that only need to dispatch analysis
 * jobs once evidence becomes visible (e.g. the telemetry pipeline after trace
 * summaries materialize).
 *
 * Deliberately excludes every execution-only dependency: no model invoker, no
 * check metering recorder, no finding writer, no gateway model readiness resolver.
 * Execution lives in createChecksServices in services.ts; producers do not invoke models.
 */
export interface ChecksEnqueuers {
  checkRuleEnqueuer?: CheckRuleEnqueuer;
}

export interface CreateChecksEnqueuersOptions {
  analysisStores: ChecksStores;
  conversationEvidenceQueryService?: ConversationEvidenceQueryService;
  jobDispatcher?: CheckTaskDispatcher;
  inactivityDelayMs?: number;
  analysisRunHistory?: import('@provon/observability/analysis/run-history').AnalysisRunHistory;
  checkCreditsGate?: CheckCreditsGate;
}

export function createChecksEnqueuers(opts: CreateChecksEnqueuersOptions): ChecksEnqueuers {
  const checkRuleEnqueuer =
    opts.analysisStores.checkRuleStore &&
    opts.conversationEvidenceQueryService &&
    opts.jobDispatcher
      ? new CheckRuleEnqueuer({
          store: opts.analysisStores.checkRuleStore,
          analysisRunHistory: opts.analysisRunHistory,
          findingQueryStore: opts.analysisStores.findingStore,
          creditsGate: opts.checkCreditsGate,
          conversationEvidence: opts.conversationEvidenceQueryService,
          jobDispatcher: opts.jobDispatcher,
          ...(opts.analysisStores.checkBackfillStore
            ? { backfillStore: opts.analysisStores.checkBackfillStore }
            : {}),
          ...(opts.inactivityDelayMs !== undefined
            ? { inactivityDelayMs: opts.inactivityDelayMs }
            : {}),
        })
      : undefined;

  return {
    ...(checkRuleEnqueuer ? { checkRuleEnqueuer } : {}),
  };
}
