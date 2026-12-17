import { Hono } from 'hono';
import type { Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { actionHash } from '@provon/guardrails/agent-tool-evidence';
import { checkAgentToolCall, type ToolCheckResult } from '@provon/guardrails/tool-checks';
import {
  isResponse,
  requireApiKeyCapability,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { GUARDRAIL_EVALUATION_BODY_LIMIT_BYTES } from '../http/hono/body-limit.js';
import { guardrailVerdictCache } from '../gateway/plugins/guardrails/verdict-cache.js';
import type { GatewayToolCheckPolicy, ToolCheckPolicySource } from '../mcp/tool-check-settings.js';
import type { GatewayModelClient } from '../host-adapters/gateway-model-client.js';
import type { OTelSpan } from '@provon/telemetry-schema';
import { guardrailModelCapabilities } from '../host-adapters/guardrail-model-invoker.js';
import { parseGuardrailEvaluationRequest } from './guardrail-evaluation-request.js';
import {
  toolCallDecision,
  type GuardrailEvaluationFailure,
  type GuardrailEvaluationResponseBody,
} from './tool-call-decision.js';

/**
 * The server budget stays below every shipped hook timeout (CLI 9s, DSH 8s),
 * so a slow review reports `timed_out` instead of the client giving up first.
 */
const REVIEW_TIMEOUT_MS = 7_000;

export interface AgentHookGuardrailEvaluationRoutesOptions {
  authResolver?: AuthResolver;
  settings: ToolCheckPolicySource;
  modelClient?: GatewayModelClient;
  /**
   * Persists model-review spans under the hook's own trace. The hook supplies
   * `x-otel-trace-id` and `x-otel-parent-span-id`; without both, review spans
   * are not written at all instead of becoming standalone traces.
   */
  writeModelReviewTrace?: (input: AgentHookModelReviewTrace) => Promise<void>;
  maxBodyBytes?: number;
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

/**
 * Synchronous guardrail decision route for local agent hooks.
 *
 * The request is an evidence envelope, not a provider payload: the pending
 * action is its own field, so the reviewed action cannot be confused with the
 * tail of the conversation. This route never executes or rewrites the call.
 */
export function createAgentHookGuardrailEvaluationRoutes(
  opts: AgentHookGuardrailEvaluationRoutesOptions,
): Hono {
  const route = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();
  const now = opts.now ?? Date.now;
  const newReviewId = opts.newReviewId ?? defaultReviewId;

  route.post('/v1/guardrails/evaluate', async (c) => {
    const startedAt = now();
    const requestContext = await resolveRequestContext(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const capabilityError = requireApiKeyCapability(requestContext, 'guardrails:evaluate');
    if (capabilityError) return capabilityError;

    const body = await readBody(c, opts.maxBodyBytes ?? GUARDRAIL_EVALUATION_BODY_LIMIT_BYTES);
    if (isResponse(body)) return body;
    const parsed = parseGuardrailEvaluationRequest(body);
    if (!parsed.ok)
      return jsonErrorResponse(400, 'INVALID_REQUEST', parsed.error.message, {
        ...(parsed.error.field ? { field: parsed.error.field } : {}),
      });

    const evidence = parsed.value;
    const reviewId = newReviewId();
    const hash = await actionHash(evidence.pendingToolCall);
    const callId = evidence.pendingToolCall.callId ?? hash;
    const reviewTrace = hookTraceContext(
      c.req.header('x-otel-trace-id'),
      c.req.header('x-otel-parent-span-id'),
    );
    const reviewSpans: OTelSpan[] = [];

    let policy: GatewayToolCheckPolicy;
    try {
      policy = await opts.settings.get({ projectId: requestContext.projectId });
    } catch {
      // Without project settings there is no mode and no failure policy, so the
      // hook must apply its own fail mode instead of receiving a fake allow.
      return jsonErrorResponse(
        503,
        'SETTINGS_UNAVAILABLE',
        'Guardrail settings could not be loaded.',
      );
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
    const reviewSignal = AbortSignal.any([abort.signal, c.req.raw.signal]);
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
            ...(opts.modelClient ? { modelClient: opts.modelClient } : {}),
            requestContext: () => requestModelContext(requestContext),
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
          verdictCache: guardrailVerdictCache(
            `${requestContext.organizationId}:${requestContext.projectId}`,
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
      aborted: c.req.raw.signal.aborted,
    });
    // Only blocked and ask decisions keep the reviewer call record; an allowed
    // call has no evidence to explain and must not create trace noise.
    if (
      opts.writeModelReviewTrace &&
      reviewTrace &&
      reviewSpans.length > 0 &&
      (responseBody.decision === 'deny' || responseBody.decision === 'ask')
    ) {
      // Trace persistence is evidence, not the decision. Schedule it without
      // awaiting so a slow/degraded trace store cannot push the response past
      // the hook client timeout (CLI 9s vs the 7s review budget). Workers keep
      // the task alive with waitUntil; Node detaches it. Failures are logged.
      const write = opts.writeModelReviewTrace({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        traceId: reviewTrace.traceId,
        spans: reviewSpans,
        startedAtMs: startedAt,
        endedAtMs: now(),
      });
      const tracked = write.catch((error: unknown) => {
        console.error('[guardrail] model review trace write failed', error);
      });
      try {
        const executionCtx = c.executionCtx;
        if (executionCtx && typeof executionCtx.waitUntil === 'function') {
          executionCtx.waitUntil(tracked);
        }
      } catch {
        // Node has no execution context; `tracked` is already detached and
        // handles its own rejection.
      }
    }
    return c.json<GuardrailEvaluationResponseBody>(responseBody);
  });

  return route;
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

async function readBody(c: Context, maxBodyBytes: number): Promise<unknown | Response> {
  const contentLength = Number(c.req.header('content-length') ?? '');
  if (Number.isFinite(contentLength) && contentLength > maxBodyBytes)
    return jsonErrorResponse(413, 'PAYLOAD_TOO_LARGE', 'Guardrail evaluation request is too large');
  try {
    const raw = await c.req.text();
    if (new TextEncoder().encode(raw).byteLength > maxBodyBytes)
      return jsonErrorResponse(
        413,
        'PAYLOAD_TOO_LARGE',
        'Guardrail evaluation request is too large',
      );
    return JSON.parse(raw);
  } catch {
    return jsonErrorResponse(400, 'INVALID_REQUEST', 'Guardrail evaluation request must be JSON');
  }
}
