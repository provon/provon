import { computeActionHash } from './action-hash.js';
import { ProvonError } from './errors.js';
import type {
  AskPolicy,
  Decision,
  EnforcementErrorInfo,
  EnforcementResult,
  EvaluateResult,
  FailMode,
  PendingToolCallRequest,
} from './types.js';

export const REASON_HASH_MISMATCH = 'Provon guard returned a decision for a different action.';
export const REASON_HASH_UNVERIFIABLE = 'Provon guard could not verify the reviewed action.';
export const REASON_NOT_EVALUATED = 'Guardrail evaluation did not run.';
export const REASON_ASK_DENIED = 'Confirmation required before running this tool call.';
export const REASON_TOO_LARGE = 'Tool call is too large for guardrail evaluation.';

export function isCursorRejection(error: unknown): boolean {
  return (
    error instanceof ProvonError &&
    error.status === 400 &&
    error.code === 'INVALID_GUARD_REQUEST' &&
    error.field === 'cursor'
  );
}

/** Maps a failed transport/policy call through the configured fail mode. */
export function failureEnforcement(error: unknown, failMode: FailMode): EnforcementResult {
  const info = errorInfo(error);
  if (info.status === 401 || info.status === 403) {
    return denied(info.message, true, null, info);
  }
  if (info.status === 413) {
    return denied(info.message || REASON_TOO_LARGE, true, null, info);
  }
  if (failMode === 'closed') {
    return denied(info.message, true, null, info);
  }
  return {
    decision: 'allow',
    allowed: true,
    reason: null,
    failed: true,
    status: null,
    result: null,
    error: info,
  };
}

/** Classifies a successful HTTP evaluation into an enforceable decision. */
export async function classifyEvaluation(
  result: EvaluateResult,
  toolCall: Pick<PendingToolCallRequest, 'kind' | 'name' | 'arguments'>,
  options: { failMode: FailMode; onAsk?: AskPolicy } = { failMode: 'open' },
): Promise<EnforcementResult> {
  let expected: string;
  try {
    expected = await computeActionHash({
      kind: toolCall.kind,
      name: toolCall.name,
      arguments: toolCall.arguments,
    });
  } catch {
    return denied(REASON_HASH_UNVERIFIABLE, true, result, null);
  }
  if (!result.actionHash || result.actionHash !== expected) {
    return denied(REASON_HASH_MISMATCH, true, result, null);
  }

  let decision: Decision = result.decision;
  let reason = result.reason;
  let failed = false;
  if (result.status === 'not_evaluated') {
    failed = true;
    if (options.failMode === 'closed') {
      decision = 'deny';
      reason = result.reason ?? REASON_NOT_EVALUATED;
    }
  } else if (
    result.status === 'failed' ||
    result.status === 'timed_out' ||
    result.status === 'aborted'
  ) {
    failed = true;
    reason = result.reason ?? result.failure?.message ?? null;
  }

  if (decision === 'ask' && (options.onAsk ?? 'deny') !== 'return') {
    decision = 'deny';
    reason = reason ?? REASON_ASK_DENIED;
  }

  return {
    decision,
    allowed: decision === 'allow',
    reason,
    failed,
    status: result.status,
    result,
    error: null,
  };
}

function denied(
  reason: string,
  failed: boolean,
  result: EvaluateResult | null,
  error: EnforcementErrorInfo | null,
): EnforcementResult {
  return {
    decision: 'deny',
    allowed: false,
    reason,
    failed,
    status: result?.status ?? null,
    result,
    error,
  };
}

function errorInfo(error: unknown): EnforcementErrorInfo {
  if (error instanceof ProvonError) {
    return {
      code: error.code,
      ...(error.status !== undefined ? { status: error.status } : {}),
      message: error.message,
    };
  }
  return {
    code: 'error',
    message: error instanceof Error ? error.message : String(error),
  };
}
