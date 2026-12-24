import type { ToolCallIdentity } from './action-hash.js';
import { computeActionHash } from './action-hash.js';
import type { GuardEnforcementError, GuardEvaluation, GuardVerdict } from './types.js';
import type { AskPolicy, FailureHandling } from './types.js';
import { isCallerError, ProvonError } from './errors.js';

const REASON_HASH_MISMATCH = 'Provon guard returned a decision for a different action.';
const REASON_HASH_UNVERIFIABLE = 'Provon guard could not verify the reviewed action.';
const REASON_NOT_EVALUATED = 'Guardrail evaluation did not run.';
const REASON_ASK_DENIED = 'Confirmation required before running this tool call.';
const REASON_TOO_LARGE = 'Tool call is too large for guardrail evaluation.';

interface ClassificationPolicy {
  onAsk: AskPolicy;
  onFailure: FailureHandling;
}

export function toProvonError(error: unknown): ProvonError {
  if (error instanceof ProvonError) return error;
  return new ProvonError(error instanceof Error ? error.message : String(error), {
    code: 'network_error',
    cause: error,
  });
}

function errorInfo(error: ProvonError): GuardEnforcementError {
  return {
    code: error.code,
    ...(error.status !== undefined ? { status: error.status } : {}),
    message: error.message,
  };
}

function deniedWithError(reason: string, error: GuardEnforcementError): GuardVerdict {
  return {
    decision: 'deny',
    allowed: false,
    failed: true,
    reason,
    evaluation: null,
    error,
  };
}

function deniedForHash(
  code: 'action_hash_mismatch' | 'action_hash_unverifiable',
  reason: string,
): GuardVerdict {
  return {
    decision: 'deny',
    allowed: false,
    failed: true,
    reason,
    evaluation: null,
    error: { code, message: reason },
  };
}

/** 将一次 HTTP 评估结果分类为宿主可执行的 GuardVerdict。 */
export async function classifyGuardEvaluation(
  evaluation: GuardEvaluation,
  toolCall: ToolCallIdentity,
  policy: ClassificationPolicy,
): Promise<GuardVerdict> {
  let expected: string;
  try {
    expected = await computeActionHash(toolCall);
  } catch {
    return deniedForHash('action_hash_unverifiable', REASON_HASH_UNVERIFIABLE);
  }
  if (evaluation.actionHash.length === 0 || evaluation.actionHash !== expected) {
    return deniedForHash('action_hash_mismatch', REASON_HASH_MISMATCH);
  }

  let decision = evaluation.decision;
  let reason = evaluation.reason;
  let failed = false;

  if (evaluation.status === 'not_evaluated') {
    failed = true;
    if (policy.onFailure === 'closed') {
      decision = 'deny';
      reason = evaluation.reason ?? REASON_NOT_EVALUATED;
    }
  } else if (
    evaluation.status === 'failed' ||
    evaluation.status === 'timed_out' ||
    evaluation.status === 'aborted'
  ) {
    failed = true;
    reason = evaluation.reason ?? evaluation.failure?.message ?? null;
  }

  if (decision === 'ask' && policy.onAsk !== 'return') {
    decision = 'deny';
    reason = reason ?? REASON_ASK_DENIED;
  }

  return {
    decision,
    allowed: decision === 'allow',
    failed,
    reason,
    evaluation,
    error: null,
  };
}

/** 将请求级失败按 open / closed 分类；`throw` 策略由调用方直接抛出。 */
export function classifyGuardError(
  error: ProvonError,
  handling: Exclude<FailureHandling, 'throw'>,
): GuardVerdict {
  const info = errorInfo(error);

  if (error.status === 401 || error.status === 403) {
    return deniedWithError(error.message, info);
  }
  if (error.status === 413) {
    const fallback = 'Provon request failed with HTTP 413.';
    const reason =
      error.message.length > 0 && error.message !== fallback ? error.message : REASON_TOO_LARGE;
    return deniedWithError(reason, info);
  }
  if (handling === 'closed') {
    return {
      decision: 'deny',
      allowed: false,
      failed: true,
      reason: error.message.length > 0 ? error.message : null,
      evaluation: null,
      error: info,
    };
  }
  return {
    decision: 'allow',
    allowed: true,
    failed: true,
    reason: null,
    evaluation: null,
    error: info,
  };
}

/** 按 onFailure 处理请求级失败：调用方错误与 throw 策略直接抛出。 */
export function handleGuardFailure(error: unknown, handling: FailureHandling): GuardVerdict {
  const provonError = toProvonError(error);
  if (isCallerError(provonError)) throw provonError;
  if (handling === 'throw') throw provonError;
  return classifyGuardError(provonError, handling);
}
