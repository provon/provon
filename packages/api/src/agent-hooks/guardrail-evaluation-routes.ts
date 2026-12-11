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
import type {
  GatewayToolCheckConfig,
  GatewayToolCheckSettingsStore,
} from '@provon/meta-store/gateway/tool-check-settings';
import type { GatewayModelClient } from '../host-adapters/gateway-model-client.js';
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
  settings: GatewayToolCheckSettingsStore;
  modelClient?: GatewayModelClient;
  maxBodyBytes?: number;
  now?: () => number;
  newReviewId?: () => string;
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

    let policy: GatewayToolCheckConfig;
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
        ...policy,
        toolName: evidence.pendingToolCall.name,
        evidence,
        services: {
          ...guardrailModelCapabilities({
            ...(opts.modelClient ? { modelClient: opts.modelClient } : {}),
            requestContext: () => requestModelContext(requestContext),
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

    return c.json<GuardrailEvaluationResponseBody>(
      toolCallDecision({
        mode: policy.config.mode,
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
      }),
    );
  });

  return route;
}

function defaultReviewId(): string {
  return `rev_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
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
