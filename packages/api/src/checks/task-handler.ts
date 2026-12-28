/** Executes the concrete check task kinds used by both service entrypoints. */
import {
  type CheckTask,
  CHECK_RULE_ANALYSIS_KIND,
  CHECK_RULE_BACKFILL_KIND,
  type CheckRunTask,
  type CheckBackfillTask,
} from './tasks.js';
import { GatewayInvokeError } from '../gateway/invoke-error.js';
import { CheckInsufficientCreditsError } from './check-rule-service.js';

/** The subset of each domain service this router needs, kept structural on purpose. */
export interface CheckTaskHandlers {
  checkRuleService?: {
    processJob(job: CheckRunTask, attempts?: number): Promise<unknown>;
    processBackfillPage(job: CheckBackfillTask, attempts?: number): Promise<unknown>;
  };
}

export async function executeCheckTask(
  job: CheckTask,
  handlers: CheckTaskHandlers,
  attempts: number,
): Promise<void> {
  switch (job.kind) {
    case CHECK_RULE_ANALYSIS_KIND:
      await required(handlers.checkRuleService, 'Check rule').processJob(job, attempts);
      return;
    case CHECK_RULE_BACKFILL_KIND:
      await required(handlers.checkRuleService, 'Check rule').processBackfillPage(job, attempts);
      return;
  }
}

/**
 * Product rejections that redelivery cannot change settle as terminal failures:
 * an upstream that is not configured, or a wallet gate that denies capacity for
 * the project. Provider, network and unknown runtime errors stay retryable.
 */
export function shouldRetryCheckTaskError(error: unknown): boolean {
  if (error instanceof GatewayInvokeError && error.code === 'UPSTREAM_NOT_CONFIGURED') {
    return false;
  }
  if (error instanceof CheckInsufficientCreditsError) {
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
 * Lives here because knowing that a check run carries an originating
 * backfill id requires domain knowledge, and deployments that route jobs
 * through this module should not have to depend on each domain package just to
 * write a log line.
 */
export function checkTaskLogContext(job: CheckTask): Record<string, unknown> {
  if (job.kind === CHECK_RULE_BACKFILL_KIND) {
    return { backfillId: job.backfillId, page: job.page };
  }
  const backfillId = job.backfillId;
  return {
    conversationId: job.conversationId,
    ...(backfillId ? { backfillId } : {}),
  };
}
