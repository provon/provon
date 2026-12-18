import { actionHash } from '@provon/guardrails/agent-tool-evidence';
import { checkAgentToolCall, type ToolCheckResult } from '@provon/guardrails/tool-checks';
import type { AgentToolEvidence, ToolCallConversation } from '@provon/guardrails/types';
import type { RequestContext } from '@provon/auth/request-context';
import type { OTelSpan } from '@provon/telemetry-schema';
import { guardrailModelCapabilities } from '../host-adapters/guardrail-model-invoker.js';
import type { GatewayModelClient } from '../host-adapters/gateway-model-client.js';
import { guardrailVerdictCache } from '../gateway/plugins/guardrails/verdict-cache.js';
import type { ToolCheckPolicySource } from '../mcp/tool-check-settings.js';
import {
  toolCallDecision,
  type GuardrailEvaluationFailure,
  type GuardrailEvaluationResponseBody,
} from './tool-call-decision.js';

/**
 * The server budget stays below every shipped hook timeout (CLI 8s, DSH 8s),
 * so a slow review reports `timed_out` instead of the client giving up first.
 */
const REVIEW_TIMEOUT_MS = 7_000;

/**
 * Reads the durable trace-backed conversation window for an incremental eval.
 * OTLP/trace ingestion is the only write path; the eval request never persists.
 */
export interface ToolCallConversationHistoryReader {
  read(projectId: string, conversationId: string): Promise<ToolCallConversation | null>;
}

export interface ToolCallPreEvaluationOptions {
  settings: ToolCheckPolicySource;
  modelClient?: GatewayModelClient;
  /** Durable trace history merged with the request delta before evaluation. */
  historyReader?: ToolCallConversationHistoryReader;
  /**
   * Persists model-review spans under the hook's own trace. The caller supplies
   * `x-otel-trace-id` and `x-otel-parent-span-id`; without both, review spans
   * are not written at all instead of becoming standalone traces.
   */
  writeModelReviewTrace?: (input: AgentHookModelReviewTrace) => Promise<void>;
  now?: () => number;
  newReviewId?: () => string;
}

export interface AgentHookModelReviewTrace {
  organizationId: string;
  projectId: string;
  traceId: string;
  spans: readonly OTelSpan[];
  startedAtMs: number;
  endedAtMs: number;
}

export interface ToolCallPreEvaluationInput {
  context: RequestContext;
  evidence: AgentToolEvidence;
  traceHeaders: { traceId?: string; parentSpanId?: string };
  signal: AbortSignal;
  waitUntil?: (task: Promise<unknown>) => void;
}

export class ToolCallPolicyUnavailableError extends Error {
  constructor() {
    super('Guardrail settings could not be loaded.');
    this.name = 'ToolCallPolicyUnavailableError';
  }
}

/**
 * Synchronous tool-call guardrail evaluation shared by the project-scoped eval
 * route and the installed agent-hook route. This use case never executes or
 * rewrites the pending action.
 */
export async function evaluateToolCallPre(
  options: ToolCallPreEvaluationOptions,
  input: ToolCallPreEvaluationInput,
): Promise<GuardrailEvaluationResponseBody> {
  const now = options.now ?? Date.now;
  const newReviewId = options.newReviewId ?? defaultReviewId;
  const startedAt = now();
  const { context, evidence } = input;
  const reviewId = newReviewId();
  const hash = await actionHash(evidence.pendingToolCall);
  const callId = evidence.pendingToolCall.callId ?? hash;
  const reviewTrace = hookTraceContext(input.traceHeaders.traceId, input.traceHeaders.parentSpanId);
  const reviewSpans: OTelSpan[] = [];

  let policy;
  try {
    policy = await options.settings.get({ projectId: context.projectId });
  } catch {
    // Without project settings there is no mode and no failure policy, so the
    // hook must apply its own fail mode instead of receiving a fake allow.
    throw new ToolCallPolicyUnavailableError();
  }
  const onEvaluationFailure = policy.config.onEvaluationFailure ?? 'ask';

  let result: ToolCheckResult | null = null;
  let failure: GuardrailEvaluationFailure | null = null;
  let timedOut = false;
  const abort = new AbortController();
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, REVIEW_TIMEOUT_MS);
  // A client disconnect must cancel the upstream model review too; otherwise
  // the checker keeps running and consuming tokens until its own timeout.
  const reviewSignal = AbortSignal.any([abort.signal, input.signal]);
  try {
    result = await checkAgentToolCall({
      config: policy.config,
      rules: policy.rules,
      // Off projects carry no enabled rules; the engine posture is moot, and
      // enabled rules always evaluate with enforcement semantics while their
      // own action decides audit vs block.
      posture: 'enforce',
      toolName: evidence.pendingToolCall.name,
      evidence,
      services: {
        ...guardrailModelCapabilities({
          ...(options.modelClient ? { modelClient: options.modelClient } : {}),
          requestContext: () => requestModelContext(context),
          ...(reviewTrace
            ? {
                trace: {
                  traceId: reviewTrace.traceId,
                  parentSpanId: reviewTrace.parentSpanId,
                  purpose: 'guardrail' as const,
                },
              }
            : {}),
          onTraceSpans: (spans) => reviewSpans.push(...spans),
        }),
        verdictCache: guardrailVerdictCache(`${context.organizationId}:${context.projectId}`),
        signal: reviewSignal,
        now,
      },
    });
  } catch {
    failure = {
      kind: 'unavailable',
      message: 'Guardrail review failed before a decision.',
    };
  } finally {
    clearTimeout(timer);
  }

  const responseBody = toolCallDecision({
    mode: policy.posture,
    reviewId,
    callId,
    actionHash: hash,
    durationMs: Math.max(0, now() - startedAt),
    decisions: result?.decisions ?? [],
    checks: result?.checks ?? [],
    failure,
    onEvaluationFailure,
    timedOut,
    aborted: input.signal.aborted,
  });

  // Only blocked and ask decisions keep the reviewer call record; an allowed
  // call has no evidence to explain and must not create trace noise.
  if (
    options.writeModelReviewTrace &&
    reviewTrace &&
    reviewSpans.length > 0 &&
    (responseBody.decision === 'deny' || responseBody.decision === 'ask')
  ) {
    // Trace persistence is evidence, not the decision. Schedule it without
    // awaiting so a slow/degraded trace store cannot push the response past
    // the hook client timeout (CLI 8s vs the 7s review budget). Workers keep
    // the task alive with waitUntil; Node detaches it. Failures are logged.
    const write = options.writeModelReviewTrace({
      organizationId: context.organizationId,
      projectId: context.projectId,
      traceId: reviewTrace.traceId,
      spans: reviewSpans,
      startedAtMs: startedAt,
      endedAtMs: now(),
    });
    const tracked = write.catch((error: unknown) => {
      console.error('[guardrail] model review trace write failed', error);
    });
    input.waitUntil?.(tracked);
  }

  return responseBody;
}

function defaultReviewId(): string {
  return `rev_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
}

/** The guard span a hook already owns; invalid or partial ids are ignored. */
function hookTraceContext(
  traceId: string | undefined,
  parentSpanId: string | undefined,
): { traceId: string; parentSpanId: string } | null {
  const trace = traceId?.trim() ?? '';
  const parent = parentSpanId?.trim() ?? '';
  if (!/^[0-9a-f]{32}$/i.test(trace) || !/^[0-9a-f]{16}$/i.test(parent)) return null;
  return { traceId: trace.toLowerCase(), parentSpanId: parent.toLowerCase() };
}

function requestModelContext(requestContext: RequestContext): RequestContext {
  return {
    organizationId: requestContext.organizationId,
    projectId: requestContext.projectId,
    actor: { type: 'system' },
  };
}
