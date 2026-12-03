/** Executes the concrete diagnostic task kinds used by both service entrypoints. */
import {
  type DiagnosticTask,
  DIAGNOSTIC_RULE_ANALYSIS_KIND,
  DIAGNOSTIC_RULE_BACKFILL_KIND,
  type DiagnosticRunTask,
  type DiagnosticBackfillTask,
} from './tasks.js';
import { GatewayInvokeError } from '../gateway/invoke-error.js';
import { DiagnosisInsufficientCreditsError } from './diagnostic-rule-service.js';

/** The subset of each domain service this router needs, kept structural on purpose. */
export interface DiagnosticTaskHandlers {
  diagnosticRuleService?: {
    processJob(job: DiagnosticRunTask, attempts?: number): Promise<unknown>;
    processBackfillPage(job: DiagnosticBackfillTask, attempts?: number): Promise<unknown>;
  };
}

export async function executeDiagnosticTask(
  job: DiagnosticTask,
  handlers: DiagnosticTaskHandlers,
  attempts: number,
): Promise<void> {
  switch (job.kind) {
    case DIAGNOSTIC_RULE_ANALYSIS_KIND:
      await required(handlers.diagnosticRuleService, 'Diagnostic rule').processJob(job, attempts);
      return;
    case DIAGNOSTIC_RULE_BACKFILL_KIND:
      await required(handlers.diagnosticRuleService, 'Diagnostic rule').processBackfillPage(
        job,
        attempts,
      );
      return;
  }
}

/**
 * Product rejections that redelivery cannot change settle as terminal failures:
 * an upstream that is not configured, or a wallet gate that denies capacity for
 * the project. Provider, network and unknown runtime errors stay retryable.
 */
export function shouldRetryDiagnosticTaskError(error: unknown): boolean {
  if (error instanceof GatewayInvokeError && error.code === 'UPSTREAM_NOT_CONFIGURED') {
    return false;
  }
  if (error instanceof DiagnosisInsufficientCreditsError) {
    return false;
  }
  return true;
}

function required<T>(service: T | undefined, label: string): T {
  if (!service) throw new Error(`${label} runtime is not configured.`);
  return service;
}

/**
 * Identifying fields worth logging when a job fails.
 *
 * Lives here because knowing that a diagnostic run carries an originating
 * backfill id requires domain knowledge, and deployments that route jobs
 * through this module should not have to depend on each domain package just to
 * write a log line.
 */
export function diagnosticTaskLogContext(job: DiagnosticTask): Record<string, unknown> {
  if (job.kind === DIAGNOSTIC_RULE_BACKFILL_KIND) {
    return { backfillId: job.backfillId, page: job.page };
  }
  const backfillId = job.backfillId;
  return {
    conversationId: job.conversationId,
    ...(backfillId ? { backfillId } : {}),
  };
}
