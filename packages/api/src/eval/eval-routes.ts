import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  requirePublicApiKey,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { EVALUATION_BODY_LIMIT_BYTES } from '../http/hono/body-limit.js';
import {
  diagnosticRuleErrorResponse,
  discoveryErrorResponse,
} from '../diagnostics/error-responses.js';
import {
  DiagnosticDiscoveryError,
  type DiagnosticRuleEnqueuer,
} from '../diagnostics/diagnostic-rule-service.js';
import { buildToolCallEvidence, parseEvalRequest } from './eval-request.js';
import {
  decodeEvalCursor,
  encodeEvalCursor,
  mergeIncrementalConversation,
} from './incremental-conversation.js';
import type { ConversationSettledEvalResponse } from './eval-types.js';
import {
  evaluateToolCallPre,
  ToolCallPolicyUnavailableError,
  type ToolCallPreEvaluationOptions,
} from './tool-call-pre-evaluation.js';

export interface EvalRoutesOptions {
  authResolver?: AuthResolver;
  toolCallPre?: ToolCallPreEvaluationOptions;
  conversationSettled?: {
    ruleService: DiagnosticRuleEnqueuer;
  };
  maxBodyBytes?: number;
}

export function createEvalRoutes(options: EvalRoutesOptions): Hono {
  const route = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();

  route.post('/v1/eval', (c) => handleEval(c, authResolver, options, undefined));
  route.post('/v1/projects/:projectId/eval', (c) =>
    handleEval(c, authResolver, options, c.req.param('projectId')),
  );

  return route;
}

async function handleEval(
  c: Context,
  authResolver: AuthResolver,
  options: EvalRoutesOptions,
  requestedProjectId: string | undefined,
): Promise<Response> {
  const requestContext = await resolveRequestContext(authResolver, c.req.raw, requestedProjectId);
  if (isResponse(requestContext)) return requestContext;

  // The key-derived route has no path tenant, so it must never fall back to a
  // session user's first project. Project-scoped callers use the nested route.
  if (requestedProjectId === undefined) {
    const apiKeyError = requirePublicApiKey(requestContext);
    if (apiKeyError) return apiKeyError;
  }

  const body = await readBody(c, options.maxBodyBytes ?? EVALUATION_BODY_LIMIT_BYTES);
  if (isResponse(body)) return body;

  const parsed = parseEvalRequest(body);
  if (!parsed.ok) {
    return jsonErrorResponse(400, 'INVALID_EVAL_REQUEST', parsed.error.message, {
      ...(parsed.error.field ? { field: parsed.error.field } : {}),
    });
  }

  if (parsed.value.stage === 'tool_call_pre') {
    const accessError = requireApiKeyCapabilityOrProjectPermission(
      requestContext,
      'evaluations:invoke',
      'project:read',
    );
    if (accessError) return accessError;

    if (!options.toolCallPre) return stageUnavailableResponse('tool_call_pre');
    const envelope = parsed.value;
    const cursorState = decodeEvalCursor(envelope.cursor);
    if (
      envelope.cursor &&
      (!cursorState || cursorState.conversationId !== envelope.conversationId)
    ) {
      return jsonErrorResponse(
        400,
        'INVALID_EVAL_REQUEST',
        'cursor does not match conversationId',
        {
          field: 'cursor',
        },
      );
    }
    try {
      const stored = options.toolCallPre.historyReader
        ? await options.toolCallPre.historyReader.read(
            requestContext.projectId,
            envelope.conversationId,
          )
        : null;
      const conversation = mergeIncrementalConversation({
        stored,
        delta: envelope.delta,
        retainedUserInstructions: envelope.retainedUserInstructions,
        isCompacted: envelope.isCompacted,
      });
      const evidence = buildToolCallEvidence(envelope, conversation);
      const guardrailResponse = await evaluateToolCallPre(options.toolCallPre, {
        context: requestContext,
        evidence,
        traceHeaders: {
          traceId: c.req.header('x-otel-trace-id'),
          parentSpanId: c.req.header('x-otel-parent-span-id'),
        },
        signal: c.req.raw.signal,
        waitUntil: (task) => {
          try {
            c.executionCtx?.waitUntil(task);
          } catch {
            // Node has no execution context; the detached task handles errors.
          }
        },
      });
      const cursor = encodeEvalCursor({
        v: 1,
        conversationId: envelope.conversationId,
        ...(cursorState?.watermark !== undefined ? { watermark: cursorState.watermark } : {}),
      });
      return c.json({ ...guardrailResponse, stage: 'tool_call_pre', cursor });
    } catch (error) {
      if (error instanceof ToolCallPolicyUnavailableError)
        return jsonErrorResponse(503, 'SETTINGS_UNAVAILABLE', error.message);
      throw error;
    }
  }

  const accessError = requireApiKeyCapabilityOrProjectPermission(
    requestContext,
    'evaluations:invoke',
    'project:update',
  );
  if (accessError) return accessError;

  if (!options.conversationSettled) return stageUnavailableResponse('conversation_settled');
  try {
    const submission = await options.conversationSettled.ruleService.enqueueSettledRun(
      requestContext.projectId,
      {
        conversationId: parsed.value.conversationId,
        ...(parsed.value.traceIds ? { traceIds: parsed.value.traceIds } : {}),
      },
    );
    const response: ConversationSettledEvalResponse = {
      evaluationId: submission.runId,
      stage: 'conversation_settled',
      status: 'accepted',
      conversationId: submission.conversationId,
      runId: submission.runId,
      revision: submission.revision,
      enabledRules: submission.enabledRules,
      runsCreated: submission.runsCreated,
      deduplicated: submission.runId !== null && submission.runsCreated === 0,
    };
    return c.json(response, 202);
  } catch (error) {
    if (error instanceof DiagnosticDiscoveryError) return discoveryErrorResponse(error);
    return diagnosticRuleErrorResponse(error);
  }
}

function stageUnavailableResponse(stage: 'tool_call_pre' | 'conversation_settled'): Response {
  return jsonErrorResponse(
    503,
    'EVAL_STAGE_UNAVAILABLE',
    `${stage} evaluation is not available in this deployment.`,
  );
}

async function readBody(c: Context, maxBodyBytes: number): Promise<unknown | Response> {
  const contentLength = Number(c.req.header('content-length') ?? '');
  if (Number.isFinite(contentLength) && contentLength > maxBodyBytes)
    return jsonErrorResponse(413, 'EVAL_PAYLOAD_TOO_LARGE', 'Evaluation request is too large');
  try {
    const raw = await c.req.text();
    if (new TextEncoder().encode(raw).byteLength > maxBodyBytes)
      return jsonErrorResponse(413, 'EVAL_PAYLOAD_TOO_LARGE', 'Evaluation request is too large');
    return JSON.parse(raw);
  } catch {
    return jsonErrorResponse(400, 'INVALID_EVAL_REQUEST', 'Evaluation request must be JSON');
  }
}
