import { actionHash } from '@provon/guardrails/agent-tool-evidence';
import { checkAgentToolCall, type ToolCheckResult } from '@provon/guardrails/tool-checks';
import type { AgentToolEvidence, ToolCallConversation } from '@provon/guardrails/types';
import type { OrganizationRequestContext, RequestContext } from '@provon/auth/request-context';
import {
  GUARDRAIL_MATCH_EVENT,
  GUARDRAIL_PLUGIN_ID_ATTRIBUTE,
} from '@provon/observability/guardrails/hits';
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
 * Guard evaluation scope. Rules are organization configuration, so any valid
 * API key can evaluate them; `projectId` is present when the session is
 * attributed to a project (a task-dispatched session) and absent for
 * organization-only interactive sessions.
 */
export interface GuardEvaluationScope extends OrganizationRequestContext {
  projectId?: string;
}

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
   * Persists guard decision and model-review spans under the request's trace.
   * Hooks supply both `x-otel-trace-id` and `x-otel-parent-span-id`; SDK
   * callers opt into a server-recorded decision span with
   * `x-provon-record-decision: 1` (a trace id may be derived per conversation).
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
  context: GuardEvaluationScope;
  evidence: AgentToolEvidence;
  traceHeaders: { traceId?: string; parentSpanId?: string };
  /**
   * Record one `provon.guard.tool_call` span for every decision (including
   * allow). Agent hooks upload that span themselves; SDK callers opt in through
   * `x-provon-record-decision: 1` so they appear in the same trace funnel.
   */
  recordDecision?: boolean;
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
  const conversationId = evidence.conversationId ?? 'unknown';
  const projectId = context.projectId;
  const decisionTrace =
    input.recordDecision === true && projectId
      ? await decisionTraceContext(
          input.traceHeaders.traceId,
          input.traceHeaders.parentSpanId,
          context.organizationId,
          projectId,
          conversationId,
        )
      : null;
  const reviewTrace = decisionTrace
    ? { traceId: decisionTrace.traceId, parentSpanId: decisionTrace.spanId }
    : hookTraceContext(input.traceHeaders.traceId, input.traceHeaders.parentSpanId);
  const reviewSpans: OTelSpan[] = [];

  let policy;
  try {
    policy = await options.settings.get({ organizationId: context.organizationId });
  } catch {
    // Without organization settings there is no mode and no failure policy, so
    // the hook must apply its own fail mode instead of receiving a fake allow.
    throw new ToolCallPolicyUnavailableError();
  }
  const onEvaluationFailure = policy.config.onEvaluationFailure ?? 'ask';
  // Model-backed rules need a project-attributable gateway request; without a
  // project (an organization-only interactive session) only deterministic
  // rules participate.
  const modelProjectContext =
    projectId && options.modelClient ? requestModelContext(context, projectId) : null;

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
        ...(options.modelClient && modelProjectContext
          ? guardrailModelCapabilities({
              modelClient: options.modelClient,
              requestContext: () => modelProjectContext,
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
            })
          : {}),
        verdictCache: guardrailVerdictCache(
          `${context.organizationId}:${projectId ?? 'organization'}`,
        ),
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

  const endedAt = now();
  const decisionSpan =
    decisionTrace && projectId
      ? buildDecisionSpan({
          trace: decisionTrace,
          startedAtMs: startedAt,
          endedAtMs: endedAt,
          projectId,
          conversationId,
          source: evidence.source,
          toolName: evidence.pendingToolCall.name,
          cwd: evidence.pendingToolCall.cwd,
          response: responseBody,
        })
      : null;
  const traceSpans: OTelSpan[] = [...(decisionSpan ? [decisionSpan] : []), ...reviewSpans];
  const writeReviewTrace =
    !decisionSpan &&
    reviewSpans.length > 0 &&
    (responseBody.decision === 'deny' || responseBody.decision === 'ask');
  // Without an opt-in decision span only blocked/ask reviews keep the reviewer
  // call record. With it, every decision is recorded for the guard funnel.
  if (
    options.writeModelReviewTrace &&
    reviewTrace &&
    projectId &&
    (decisionSpan || writeReviewTrace)
  ) {
    // Trace persistence is evidence, not the decision. Schedule it without
    // awaiting so a slow/degraded trace store cannot push the response past
    // the hook client timeout (CLI 8s vs the 7s review budget). Workers keep
    // the task alive with waitUntil; Node detaches it. Failures are logged.
    const write = options.writeModelReviewTrace({
      organizationId: context.organizationId,
      projectId,
      traceId: reviewTrace.traceId,
      spans: traceSpans,
      startedAtMs: startedAt,
      endedAtMs: endedAt,
    });
    const tracked = write.catch((error: unknown) => {
      console.error('[guardrail] trace write failed', error);
    });
    input.waitUntil?.(tracked);
  }

  return responseBody;
}

interface DecisionTraceContext {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
}

/**
 * Trace context for an SDK-recorded decision. A caller-supplied trace id joins
 * the host trace; otherwise one deterministic trace per conversation keeps
 * repeated decisions together. The decision span is the parent of any model
 * review spans so the whole evaluation lands in one trace.
 */
async function decisionTraceContext(
  rawTraceId: string | undefined,
  rawParentSpanId: string | undefined,
  organizationId: string,
  projectId: string,
  conversationId: string,
): Promise<DecisionTraceContext> {
  const headerTraceId = normalizedHex(rawTraceId, 32);
  const headerParentSpanId = normalizedHex(rawParentSpanId, 16);
  const traceId =
    headerTraceId ?? (await conversationTraceId(organizationId, projectId, conversationId));
  return {
    traceId,
    spanId: randomSpanId(),
    parentSpanId: headerParentSpanId,
  };
}

async function conversationTraceId(
  organizationId: string,
  projectId: string,
  conversationId: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(
    `provon:guard:${organizationId}:${projectId}:${conversationId}`,
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
  // A W3C trace id must not be all zeros.
  return /^0+$/.test(hex) ? `00000000000000000000000000000001` : hex;
}

function randomSpanId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
}

function normalizedHex(value: string | undefined, length: number): string | null {
  const trimmed = value?.trim() ?? '';
  if (!new RegExp(`^[0-9a-f]{${length}}$`, 'i').test(trimmed)) return null;
  if (/^0+$/.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

function buildDecisionSpan(input: {
  trace: DecisionTraceContext;
  startedAtMs: number;
  endedAtMs: number;
  projectId: string;
  conversationId: string;
  source: string | undefined;
  toolName: string;
  cwd: string | undefined;
  response: GuardrailEvaluationResponseBody;
}): OTelSpan {
  const { response } = input;
  const rule = response.rule;
  const assessment = response.assessment;
  return {
    trace_id: input.trace.traceId,
    span_id: input.trace.spanId,
    parent_span_id: input.trace.parentSpanId,
    name: 'provon.guard.tool_call',
    kind: 'INTERNAL',
    start_ms: input.startedAtMs,
    end_ms: input.endedAtMs,
    status: response.decision === 'allow' ? 'OK' : 'ERROR',
    conversation_id: input.conversationId,
    user_id: null,
    attributes: {
      'gen_ai.conversation.id': input.conversationId,
      'provon.source': input.source ?? 'sdk',
      'provon.tool.name': input.toolName,
      'provon.guard.decision': response.decision,
      ...(response.decision === 'ask'
        ? { 'error.type': 'provon_guard_asked' }
        : response.decision === 'deny'
          ? { 'error.type': 'provon_guard_denied' }
          : {}),
      'provon.guard.mode': response.mode,
      'provon.guard.status': response.status,
      'provon.guard.matched': response.matched,
      'provon.guard.would_block': response.wouldBlock,
      'provon.guard.would_ask': response.wouldAsk,
      'provon.guard.decision_source': response.decisionSource,
      ...(rule
        ? {
            'provon.guard.rule': rule.pluginId,
            'provon.guard.action': rule.action,
          }
        : {}),
      ...(assessment
        ? {
            'provon.guard.assessment.outcome': assessment.outcome,
            'provon.guard.assessment.p_deny': assessment.pDeny,
            'provon.guard.assessment.risk': assessment.riskLevel,
            'provon.guard.assessment.authorization': assessment.userAuthorization,
          }
        : {}),
      ...(response.failure
        ? {
            'provon.guard.failed': true,
            'provon.guard.failure.kind': response.failure.kind,
          }
        : {}),
      ...(response.reason ? { 'provon.guard.reason': response.reason } : {}),
      ...(input.cwd ? { 'provon.cwd': input.cwd } : {}),
    },
    resource_attributes: {
      'service.name': 'provon-sdk',
      'provon.project_id': input.projectId,
    },
    scope_name: 'provon.guard',
    events:
      response.matched && rule
        ? [
            {
              name: GUARDRAIL_MATCH_EVENT,
              time_ms: input.endedAtMs,
              attributes: {
                [GUARDRAIL_PLUGIN_ID_ATTRIBUTE]: rule.pluginId,
                'provon.guard.action': rule.action,
                'provon.guard.direction': rule.direction,
                ...(rule.category ? { 'provon.guard.category': rule.category } : {}),
              },
            },
          ]
        : [],
  };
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

function requestModelContext(
  requestContext: OrganizationRequestContext,
  projectId: string,
): RequestContext {
  return {
    organizationId: requestContext.organizationId,
    projectId,
    actor: { type: 'system' },
  };
}
