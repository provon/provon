import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import {
  isResponse,
  requireApiKeyCapability,
  requireApiKeyCapabilityOrProjectPermission,
  resolveOrganizationApiKey,
  headerProjectId,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { buildToolCallEvidence, parseGuardRequest } from './guard-request.js';
import {
  decodeGuardCursor,
  encodeGuardCursor,
  mergeIncrementalConversation,
} from './incremental-conversation.js';
import {
  evaluateToolCallPre,
  ToolCallPolicyUnavailableError,
  type GuardEvaluationScope,
  type ToolCallPreEvaluationOptions,
} from './tool-call-pre-evaluation.js';

export interface GuardRoutesOptions {
  authResolver?: AuthResolver;
  toolCallPre?: ToolCallPreEvaluationOptions;
}

export function createGuardRoutes(options: GuardRoutesOptions): Hono {
  const route = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();

  route.post('/v1/guard', (c) => handleGuard(c, authResolver, options, requestedProjectHeader(c)));
  route.post('/v1/projects/:projectId/guard', (c) =>
    handleGuard(c, authResolver, options, c.req.param('projectId')),
  );

  return route;
}

function requestedProjectHeader(c: Context): string | undefined {
  const value = c.req.header('x-provon-project-id')?.trim();
  return value ? value : undefined;
}

async function handleGuard(
  c: Context,
  authResolver: AuthResolver,
  options: GuardRoutesOptions,
  requestedProjectId: string | undefined,
): Promise<Response> {
  const resolved = await resolveGuardScope(c, authResolver, requestedProjectId);
  if (isResponse(resolved)) return resolved;
  const scope = resolved;

  const body = await readBody(c);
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
    const stored =
      options.toolCallPre.historyReader && scope.projectId
        ? await options.toolCallPre.historyReader.read(scope.projectId, envelope.conversationId)
        : null;
    const conversation = mergeIncrementalConversation({
      stored,
      delta: envelope.delta,
      retainedUserInstructions: envelope.retainedUserInstructions,
      isCompacted: envelope.isCompacted,
    });
    const evidence = buildToolCallEvidence(envelope, conversation);
    const decision = await evaluateToolCallPre(options.toolCallPre, {
      context: scope,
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

async function resolveGuardScope(
  c: Context,
  authResolver: AuthResolver,
  requestedProjectId: string | undefined,
): Promise<GuardEvaluationScope | Response> {
  const projectTarget = requestedProjectId ?? headerProjectId(c.req.raw);
  if (projectTarget !== undefined) {
    const requestContext = await resolveRequestContext(authResolver, c.req.raw, projectTarget);
    if (isResponse(requestContext)) return requestContext;
    const accessError = requireApiKeyCapabilityOrProjectPermission(
      requestContext,
      'guard:invoke',
      'project:read',
    );
    if (accessError) return accessError;
    return requestContext;
  }

  // No project target: an organization-scoped API key evaluates organization
  // rules for an interactive session. Project-scoped keys keep deriving their
  // project from the key.
  const context = await resolveOrganizationApiKey(authResolver, c.req.raw);
  if (isResponse(context)) return context;
  const capabilityError = requireApiKeyCapability(context, 'guard:invoke');
  if (capabilityError) return capabilityError;
  const projectId =
    context.actor.type === 'api_key' && context.actor.apiKeyScope.type === 'project'
      ? context.actor.apiKeyScope.projectId
      : undefined;
  return {
    organizationId: context.organizationId,
    ...(projectId ? { projectId } : {}),
    actor: context.actor,
  };
}

function guardUnavailableResponse(): Response {
  return jsonErrorResponse(
    503,
    'GUARD_UNAVAILABLE',
    'Guard decisions are not available in this deployment.',
  );
}

async function readBody(c: Context): Promise<unknown | Response> {
  try {
    return JSON.parse(await c.req.text());
  } catch {
    return jsonErrorResponse(400, 'INVALID_GUARD_REQUEST', 'Guard request must be JSON');
  }
}
