import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  requirePublicApiKey,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { GUARD_BODY_LIMIT_BYTES } from '../http/hono/body-limit.js';
import { buildToolCallEvidence, parseGuardRequest } from './guard-request.js';
import {
  decodeGuardCursor,
  encodeGuardCursor,
  mergeIncrementalConversation,
} from './incremental-conversation.js';
import {
  evaluateToolCallPre,
  ToolCallPolicyUnavailableError,
  type ToolCallPreEvaluationOptions,
} from './tool-call-pre-evaluation.js';

export interface GuardRoutesOptions {
  authResolver?: AuthResolver;
  toolCallPre?: ToolCallPreEvaluationOptions;
  maxBodyBytes?: number;
}

export function createGuardRoutes(options: GuardRoutesOptions): Hono {
  const route = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();

  route.post('/v1/guard', (c) => handleGuard(c, authResolver, options, undefined));
  route.post('/v1/projects/:projectId/guard', (c) =>
    handleGuard(c, authResolver, options, c.req.param('projectId')),
  );

  return route;
}

async function handleGuard(
  c: Context,
  authResolver: AuthResolver,
  options: GuardRoutesOptions,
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

  const accessError = requireApiKeyCapabilityOrProjectPermission(
    requestContext,
    'guard:invoke',
    'project:read',
  );
  if (accessError) return accessError;

  const body = await readBody(c, options.maxBodyBytes ?? GUARD_BODY_LIMIT_BYTES);
  if (isResponse(body)) return body;

  const parsed = parseGuardRequest(body);
  if (!parsed.ok) {
    return jsonErrorResponse(400, 'INVALID_GUARD_REQUEST', parsed.error.message, {
      ...(parsed.error.field ? { field: parsed.error.field } : {}),
    });
  }

  if (!options.toolCallPre) return guardUnavailableResponse();
  const envelope = parsed.value;
  const cursorState = decodeGuardCursor(envelope.cursor);
  if (envelope.cursor && (!cursorState || cursorState.conversationId !== envelope.conversationId)) {
    return jsonErrorResponse(400, 'INVALID_GUARD_REQUEST', 'cursor does not match conversationId', {
      field: 'cursor',
    });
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
    const decision = await evaluateToolCallPre(options.toolCallPre, {
      context: requestContext,
      evidence,
      traceHeaders: {
        traceId: c.req.header('x-otel-trace-id'),
        parentSpanId: c.req.header('x-otel-parent-span-id'),
      },
      recordDecision: c.req.header('x-provon-record-decision') === '1',
      signal: c.req.raw.signal,
      waitUntil: (task) => {
        try {
          c.executionCtx?.waitUntil(task);
        } catch {
          // Node has no execution context; the detached task handles errors.
        }
      },
    });
    const cursor = encodeGuardCursor({
      v: 1,
      conversationId: envelope.conversationId,
      ...(cursorState?.watermark !== undefined ? { watermark: cursorState.watermark } : {}),
    });
    return c.json({ ...decision, cursor });
  } catch (error) {
    if (error instanceof ToolCallPolicyUnavailableError)
      return jsonErrorResponse(503, 'SETTINGS_UNAVAILABLE', error.message);
    throw error;
  }
}

function guardUnavailableResponse(): Response {
  return jsonErrorResponse(
    503,
    'GUARD_UNAVAILABLE',
    'Guard decisions are not available in this deployment.',
  );
}

async function readBody(c: Context, maxBodyBytes: number): Promise<unknown | Response> {
  const contentLength = Number(c.req.header('content-length') ?? '');
  if (Number.isFinite(contentLength) && contentLength > maxBodyBytes)
    return jsonErrorResponse(413, 'GUARD_PAYLOAD_TOO_LARGE', 'Guard request is too large');
  try {
    const raw = await c.req.text();
    if (new TextEncoder().encode(raw).byteLength > maxBodyBytes)
      return jsonErrorResponse(413, 'GUARD_PAYLOAD_TOO_LARGE', 'Guard request is too large');
    return JSON.parse(raw);
  } catch {
    return jsonErrorResponse(400, 'INVALID_GUARD_REQUEST', 'Guard request must be JSON');
  }
}
