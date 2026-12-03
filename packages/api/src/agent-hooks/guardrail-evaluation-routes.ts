import { Hono } from 'hono';
import type { Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import {
  checkAgentToolCall,
  pendingToolCall,
  type ToolCheckResult,
} from '@provon/guardrails/tool-checks';
import { guardrailDecisionDetail } from '@provon/guardrails/decision';
import {
  GUARDRAIL_ENDPOINTS,
  type GuardrailDecision,
  type GuardrailEndpoint,
} from '@provon/guardrails/types';
import {
  isResponse,
  requireApiKeyCapability,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { GUARDRAIL_EVALUATION_BODY_LIMIT_BYTES } from '../http/hono/body-limit.js';
import { guardrailVerdictCache } from '../gateway/plugins/guardrails/verdict-cache.js';
import type { GatewayToolCheckSettingsStore } from '@provon/meta-store/gateway/tool-check-settings';
import type { GatewayModelClient } from '../host-adapters/gateway-model-client.js';
import { guardrailModelCapabilities } from '../host-adapters/guardrail-model-invoker.js';

const MODEL_CHECK_TIMEOUT_MS = 6_000;
const MAX_TOOL_NAME_LENGTH = 256;
const MAX_SOURCE_LENGTH = 64;
const MAX_SESSION_ID_LENGTH = 256;
const MAX_CWD_LENGTH = 1024;

export interface AgentHookGuardrailEvaluationRoutesOptions {
  authResolver?: AuthResolver;
  settings: GatewayToolCheckSettingsStore;
  modelClient?: GatewayModelClient;
  maxBodyBytes?: number;
  now?: () => number;
}

/** The agent-lifecycle point being evaluated. */
export type GuardrailEvaluationStage = 'pre_tool_use';

export interface GuardrailEvaluationRequest {
  stage: GuardrailEvaluationStage;
  /** Wire protocol of `body`, matching the Gateway's supported request shapes. */
  endpoint: GuardrailEndpoint;
  /** Gateway-shaped request body; the last tool call is the pending call. */
  body: Record<string, unknown>;
  /** Agent hook attribution; never part of the evaluated content. */
  source?: string;
  sessionId?: string;
  cwd?: string;
}

export interface GuardrailEvaluationResponse {
  decision: 'allow' | 'deny';
  mode: 'off' | 'audit' | 'enforce';
  matched: boolean;
  wouldBlock: boolean;
  rule: ReturnType<typeof guardrailDecisionDetail> | null;
  reason: string | null;
  error?: 'evaluation_failed';
}

/**
 * Synchronous guardrail decision route for local agent hooks. The `body` uses
 * the same request shapes as the Gateway; `stage` says which lifecycle point is
 * being evaluated. `pre_tool_use` is the supported stage today. This route
 * never executes or rewrites the pending tool call.
 */
export function createAgentHookGuardrailEvaluationRoutes(
  opts: AgentHookGuardrailEvaluationRoutesOptions,
): Hono {
  const route = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();
  const now = opts.now ?? Date.now;

  route.post('/v1/guardrails/evaluate', async (c) => {
    const requestContext = await resolveRequestContext(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const capabilityError = requireApiKeyCapability(requestContext, 'guardrails:evaluate');
    if (capabilityError) return capabilityError;

    const body = await readBody(c, opts.maxBodyBytes ?? GUARDRAIL_EVALUATION_BODY_LIMIT_BYTES);
    if (isResponse(body)) return body;
    const request = parseRequest(body);
    if (isResponse(request)) return request;
    const call = pendingToolCall(request.body, request.endpoint);
    if (!call) return jsonErrorResponse(400, 'INVALID_REQUEST', 'body must contain a tool call');
    if (call.toolName.length > MAX_TOOL_NAME_LENGTH)
      return jsonErrorResponse(400, 'INVALID_REQUEST', 'tool name is too long');

    let result: ToolCheckResult;
    let mode: GuardrailEvaluationResponse['mode'];
    const abort = new AbortController();
    const modelTimeout = setTimeout(() => abort.abort(), MODEL_CHECK_TIMEOUT_MS);
    try {
      const policy = await opts.settings.get({ projectId: requestContext.projectId });
      mode = policy.config.mode;
      result = await checkAgentToolCall({
        ...policy,
        toolName: call.toolName,
        arguments: call.arguments ?? {},
        services: {
          ...guardrailModelCapabilities({
            ...(opts.modelClient ? { modelClient: opts.modelClient } : {}),
            requestContext: () => requestModelContext(requestContext),
          }),
          verdictCache: guardrailVerdictCache(
            `${requestContext.organizationId}:${requestContext.projectId}`,
          ),
          signal: abort.signal,
          now,
        },
      });
    } catch {
      return c.json<GuardrailEvaluationResponse>({
        decision: 'allow',
        mode: 'off',
        matched: false,
        wouldBlock: false,
        rule: null,
        reason: null,
        error: 'evaluation_failed',
      });
    } finally {
      clearTimeout(modelTimeout);
    }

    return c.json<GuardrailEvaluationResponse>(decisionResponse(mode, result));
  });

  return route;
}

function decisionResponse(
  mode: GuardrailEvaluationResponse['mode'],
  result: ToolCheckResult,
): GuardrailEvaluationResponse {
  const blocking = result.blockingDecision;
  const transform =
    mode === 'enforce'
      ? result.decisions.find((decision) => decision.action === 'transform')
      : undefined;
  const denied = blocking ?? transform ?? null;
  const audited = result.decisions.find((decision) => decision.action === 'audit');
  const wouldBlock = !denied && audited?.wouldAction === 'block';
  const reported = denied ?? audited ?? null;
  return {
    decision: denied ? 'deny' : 'allow',
    mode,
    matched: result.decisions.length > 0,
    wouldBlock,
    rule: reported ? guardrailDecisionDetail(reported) : null,
    reason: reported ? decisionReason(reported, Boolean(denied), wouldBlock) : null,
  };
}

const MAX_DETAIL_REASON_LENGTH = 200;

function decisionReason(decision: GuardrailDecision, denied: boolean, wouldBlock: boolean): string {
  const label = decision.pluginId.replace(/^provon\.guard\./, '');
  // Evidence reason codes (for example `semantic_checker_unavailable`) and the
  // administrator-configured denylist reason are bounded allow-listed values,
  // never matched content.
  const detail = guardrailDecisionDetail(decision).reason?.slice(0, MAX_DETAIL_REASON_LENGTH);
  const suffix = detail ? ` (${detail})` : '';
  if (!denied)
    return wouldBlock
      ? `Audit only: ${label} would block this tool call${suffix}.`
      : `Audit only: ${label} matched this tool call${suffix}.`;
  if (decision.action === 'transform')
    return `${label} requires rewriting this tool call, which this boundary cannot apply${suffix}.`;
  return `Tool call blocked by Provon guardrail ${label}${suffix}.`;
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

function parseRequest(body: unknown): GuardrailEvaluationRequest | Response {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return jsonErrorResponse(
      400,
      'INVALID_REQUEST',
      'Guardrail evaluation request must be an object',
    );
  const record = body as Record<string, unknown>;

  const stage = typeof record.stage === 'string' ? record.stage.trim() : '';
  if (!stage) return jsonErrorResponse(400, 'INVALID_REQUEST', 'stage is required');
  if (stage !== 'pre_tool_use')
    return jsonErrorResponse(400, 'INVALID_REQUEST', `Unsupported stage: ${stage}`);

  const endpoint = typeof record.endpoint === 'string' ? record.endpoint.trim() : '';
  if (!endpoint) return jsonErrorResponse(400, 'INVALID_REQUEST', 'endpoint is required');
  if (!GUARDRAIL_ENDPOINTS.includes(endpoint as GuardrailEndpoint))
    return jsonErrorResponse(400, 'INVALID_REQUEST', `Unsupported endpoint: ${endpoint}`);

  const requestBody = record.body;
  if (!requestBody || typeof requestBody !== 'object' || Array.isArray(requestBody))
    return jsonErrorResponse(400, 'INVALID_REQUEST', 'body must be an object');

  const source = boundedString(record.source, MAX_SOURCE_LENGTH);
  if (source === null) return jsonErrorResponse(400, 'INVALID_REQUEST', 'source is invalid');
  const sessionId = boundedString(record.sessionId, MAX_SESSION_ID_LENGTH);
  if (sessionId === null) return jsonErrorResponse(400, 'INVALID_REQUEST', 'sessionId is invalid');
  const cwd = boundedString(record.cwd, MAX_CWD_LENGTH);
  if (cwd === null) return jsonErrorResponse(400, 'INVALID_REQUEST', 'cwd is invalid');

  return {
    stage: 'pre_tool_use',
    endpoint: endpoint as GuardrailEndpoint,
    body: requestBody as Record<string, unknown>,
    ...(source ? { source } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(cwd ? { cwd } : {}),
  };
}

function boundedString(value: unknown, maxLength: number): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > maxLength) return null;
  return trimmed || undefined;
}
