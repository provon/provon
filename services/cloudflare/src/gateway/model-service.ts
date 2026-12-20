import type { GatewayModelMessage } from '@provon/api/gateway/runtime/model-invoker';
import { GatewayInvokeError } from '@provon/api/gateway/runtime/services';
import { testGatewayProviderConnection } from '@provon/api/gateway/management/provider-connection-test';
import type { GatewayEnv } from '../env.js';
import { getGatewayRuntime } from './composition.js';
import type { GatewayDeployment } from '@provon/api/deployments/gateway';
import {
  GATEWAY_CONNECTION_TEST_SERVICE_PATH,
  GATEWAY_EXECUTION_ERROR_HEADER,
  GATEWAY_EXECUTION_REQUEST_ID_HEADER,
  GATEWAY_EXECUTION_SERVICE_PATH,
  GATEWAY_DEFAULT_DECISION_MODEL_SERVICE_PATH,
  GATEWAY_MODEL_DECISION_SERVICE_PATH,
  GATEWAY_MODEL_SERVICE_PATH,
  PROVON_GATEWAY_USAGE_STATE_SERVICE_PATH,
  type GatewayConnectionTestServiceRequest,
  type GatewayDefaultDecisionModelServiceResponse,
  type GatewayExecutionServiceRequest,
  type GatewayModelDecisionServiceRequest,
  type GatewayModelServiceErrorResponse,
  type GatewayModelServiceRequest,
  type GatewayModelTraceWire,
  type GatewayUsageStateServiceRequest,
} from '@provon/api/gateway/runtime/internal-api';

export async function handleGatewayRuntimeRequest(
  request: Request,
  env: GatewayEnv,
  ctx: ExecutionContext,
  assembled?: GatewayDeployment,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === GATEWAY_EXECUTION_SERVICE_PATH && request.method === 'POST') {
    return handleGatewayExecutionRequest(request, env, ctx, assembled);
  }
  if (url.pathname === GATEWAY_CONNECTION_TEST_SERVICE_PATH && request.method === 'POST') {
    return handleGatewayConnectionTestRequest(request);
  }
  if (url.pathname === PROVON_GATEWAY_USAGE_STATE_SERVICE_PATH && request.method === 'POST') {
    return handleGatewayUsageStateRequest(request, env, assembled);
  }
  if (url.pathname === GATEWAY_MODEL_DECISION_SERVICE_PATH && request.method === 'POST') {
    return handleGatewayModelDecisionRequest(request, env, ctx, assembled);
  }
  if (url.pathname === GATEWAY_DEFAULT_DECISION_MODEL_SERVICE_PATH && request.method === 'POST') {
    return handleGatewayDefaultDecisionModelRequest(request, env, ctx, assembled);
  }
  if (url.pathname !== GATEWAY_MODEL_SERVICE_PATH || request.method !== 'POST') {
    return new Response('Not found', { status: 404 });
  }
  const input = parseGatewayModelServiceRequest(await request.json().catch(() => null));
  if (!input) {
    return Response.json({ error: 'invalid_gateway_model_request' }, { status: 400 });
  }
  const runtime = assembled ?? (await getGatewayRuntime(env));
  const requestScope = runtime.createRequestScope(backgroundTaskDispatcher(ctx));
  try {
    return Response.json(
      await requestScope.modelInvoker.chat({
        requestContext: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          actor: { type: 'system' },
        },
        model: input.model,
        messages: input.messages,
        ...(input.jsonMode !== undefined ? { jsonMode: input.jsonMode } : {}),
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
        ...(input.trace ? { trace: normalizeModelTrace(input.trace) } : {}),
        signal: request.signal,
      }),
    );
  } catch (error) {
    const failure: GatewayModelServiceErrorResponse =
      error instanceof GatewayInvokeError
        ? { error: error.code, message: error.message }
        : { error: 'gateway_model_invocation_failed', message: errorMessage(error) };
    return Response.json(failure, {
      status: error instanceof GatewayInvokeError ? error.status : 502,
    });
  }
}

async function handleGatewayModelDecisionRequest(
  request: Request,
  env: GatewayEnv,
  ctx: ExecutionContext,
  assembled?: GatewayDeployment,
): Promise<Response> {
  const input = parseGatewayModelDecisionServiceRequest(await request.json().catch(() => null));
  if (!input) {
    return Response.json({ error: 'invalid_gateway_model_decision_request' }, { status: 400 });
  }
  const runtime = assembled ?? (await getGatewayRuntime(env));
  const requestScope = runtime.createRequestScope(backgroundTaskDispatcher(ctx));
  try {
    return Response.json(
      await requestScope.modelInvoker.decide({
        requestContext: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          actor: { type: 'system' },
        },
        model: input.model,
        messages: input.messages,
        ...(input.decision ? { decision: input.decision } : {}),
        ...(input.answerProjection ? { answerProjection: input.answerProjection } : {}),
        ...(input.jsonMode !== undefined ? { jsonMode: input.jsonMode } : {}),
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
        ...(input.trace ? { trace: normalizeModelTrace(input.trace) } : {}),
        signal: request.signal,
      }),
    );
  } catch (error) {
    const failure: GatewayModelServiceErrorResponse =
      error instanceof GatewayInvokeError
        ? { error: error.code, message: error.message }
        : { error: 'gateway_model_decision_failed', message: errorMessage(error) };
    return Response.json(failure, {
      status: error instanceof GatewayInvokeError ? error.status : 502,
    });
  }
}

async function handleGatewayDefaultDecisionModelRequest(
  request: Request,
  env: GatewayEnv,
  ctx: ExecutionContext,
  assembled?: GatewayDeployment,
): Promise<Response> {
  const input = parseGatewayDefaultDecisionModelServiceRequest(
    await request.json().catch(() => null),
  );
  if (!input) {
    return Response.json(
      { error: 'invalid_gateway_default_decision_model_request' },
      { status: 400 },
    );
  }
  const runtime = assembled ?? (await getGatewayRuntime(env));
  const requestScope = runtime.createRequestScope(backgroundTaskDispatcher(ctx));
  const model = await requestScope.modelInvoker.resolveDefaultDecisionModel({
    organizationId: input.organizationId,
    projectId: input.projectId,
    actor: { type: 'system' },
  });
  return Response.json({ model } satisfies GatewayDefaultDecisionModelServiceResponse);
}

async function handleGatewayUsageStateRequest(
  request: Request,
  env: GatewayEnv,
  assembled?: GatewayDeployment,
): Promise<Response> {
  const input = parseGatewayUsageStateServiceRequest(await request.json().catch(() => null));
  if (!input) {
    return Response.json({ error: 'invalid_gateway_usage_state_request' }, { status: 400 });
  }
  const runtime = assembled ?? (await getGatewayRuntime(env));
  const store = runtime.gatewayUsageLimitStore;
  if (!store) {
    return Response.json({ error: 'gateway_usage_state_unavailable' }, { status: 503 });
  }
  switch (input.op) {
    case 'listPolicyUsage':
      return Response.json(await store.listPolicyUsage(input.input));
    case 'reserve':
      return Response.json(await store.reserve(input.input));
    case 'settle':
      await store.settle(input.input);
      return Response.json(null);
    case 'cancel':
      await store.cancel(input.input);
      return Response.json(null);
    case 'releaseStaleReservations':
      return Response.json(await store.releaseStaleReservations(input.input));
  }
}

async function handleGatewayConnectionTestRequest(request: Request): Promise<Response> {
  const input = parseGatewayConnectionTestServiceRequest(await request.json().catch(() => null));
  if (!input) {
    return Response.json({ error: 'invalid_gateway_connection_test_request' }, { status: 400 });
  }
  try {
    const result = await testGatewayProviderConnection(input.input);
    return Response.json(result);
  } catch (error) {
    return Response.json(
      {
        ok: false,
        status: 0,
        endpoint: null,
        durationMs: 0,
        error: error instanceof Error ? error.message : 'Connection test failed.',
        errorCategory: null,
      },
      { status: 502 },
    );
  }
}

function parseGatewayConnectionTestServiceRequest(
  value: unknown,
): GatewayConnectionTestServiceRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const request = value as Partial<GatewayConnectionTestServiceRequest>;
  if (!request.input || typeof request.input !== 'object' || Array.isArray(request.input)) {
    return null;
  }
  return request as GatewayConnectionTestServiceRequest;
}

async function handleGatewayExecutionRequest(
  request: Request,
  env: GatewayEnv,
  ctx: ExecutionContext,
  assembled?: GatewayDeployment,
): Promise<Response> {
  const input = parseGatewayExecutionServiceRequest(await request.json().catch(() => null));
  if (!input) return gatewayExecutionError('invalid_gateway_execution_request', 400);
  const runtime = assembled ?? (await getGatewayRuntime(env));
  const requestScope = runtime.createRequestScope(backgroundTaskDispatcher(ctx));
  try {
    const result = await requestScope.executionClient.execute({
      requestContext: input.requestContext,
      body: input.body,
      ...(input.path ? { path: input.path } : {}),
      signal: request.signal,
    });
    const headers = new Headers(result.response.headers);
    headers.set(GATEWAY_EXECUTION_REQUEST_ID_HEADER, result.requestId);
    return new Response(result.response.body, {
      status: result.response.status,
      statusText: result.response.statusText,
      headers,
    });
  } catch (error) {
    if (error instanceof GatewayInvokeError) {
      return gatewayExecutionError(error.code, error.status, error.message);
    }
    return gatewayExecutionError('gateway_execution_failed', 502, errorMessage(error));
  }
}

function parseGatewayUsageStateServiceRequest(
  value: unknown,
): GatewayUsageStateServiceRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const request = value as Partial<GatewayUsageStateServiceRequest>;
  if (
    request.op !== 'listPolicyUsage' &&
    request.op !== 'reserve' &&
    request.op !== 'settle' &&
    request.op !== 'cancel' &&
    request.op !== 'releaseStaleReservations'
  ) {
    return null;
  }
  if (!request.input || typeof request.input !== 'object' || Array.isArray(request.input)) {
    return null;
  }
  return request as GatewayUsageStateServiceRequest;
}

function parseGatewayExecutionServiceRequest(
  value: unknown,
): GatewayExecutionServiceRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Partial<GatewayExecutionServiceRequest>;
  const requestContext = input.requestContext;
  if (
    !requestContext ||
    typeof requestContext !== 'object' ||
    typeof requestContext.organizationId !== 'string' ||
    typeof requestContext.projectId !== 'string' ||
    !requestContext.actor ||
    typeof requestContext.actor.type !== 'string' ||
    input.body === undefined
  ) {
    return null;
  }
  return {
    requestContext,
    body: input.body,
    ...(typeof input.path === 'string' && input.path ? { path: input.path } : {}),
  };
}

function gatewayExecutionError(code: string, status: number, message = code): Response {
  return Response.json(
    { error: code, message },
    {
      status,
      headers: { [GATEWAY_EXECUTION_ERROR_HEADER]: 'true' },
    },
  );
}

function parseGatewayModelServiceRequest(value: unknown): GatewayModelServiceRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Partial<GatewayModelServiceRequest>;
  if (
    typeof input.organizationId !== 'string' ||
    typeof input.projectId !== 'string' ||
    typeof input.model !== 'string' ||
    !Array.isArray(input.messages)
  ) {
    return null;
  }
  const messages = input.messages.filter(isGatewayModelMessage);
  if (messages.length !== input.messages.length) return null;
  const trace = parseModelTrace(input.trace);
  return {
    organizationId: input.organizationId,
    projectId: input.projectId,
    model: input.model,
    messages,
    ...(typeof input.jsonMode === 'boolean' ? { jsonMode: input.jsonMode } : {}),
    ...(typeof input.temperature === 'number' && Number.isFinite(input.temperature)
      ? { temperature: input.temperature }
      : {}),
    ...(typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens)
      ? { maxTokens: input.maxTokens }
      : {}),
    ...(trace ? { trace } : {}),
  };
}

function parseGatewayModelDecisionServiceRequest(
  value: unknown,
): GatewayModelDecisionServiceRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Partial<GatewayModelDecisionServiceRequest>;
  if (
    typeof input.organizationId !== 'string' ||
    typeof input.projectId !== 'string' ||
    typeof input.model !== 'string' ||
    !Array.isArray(input.messages)
  ) {
    return null;
  }
  const messages = input.messages.filter(isGatewayModelMessage);
  if (messages.length !== input.messages.length) return null;
  const decision = input.decision;
  if (
    decision !== undefined &&
    (!decision ||
      typeof decision !== 'object' ||
      Array.isArray(decision) ||
      typeof decision.state !== 'string' ||
      !decision.questions ||
      typeof decision.questions !== 'object' ||
      Array.isArray(decision.questions))
  ) {
    return null;
  }
  const answerProjection = input.answerProjection;
  if (
    answerProjection !== undefined &&
    answerProjection !== 'guardrail-verdict' &&
    answerProjection !== 'named-answers'
  ) {
    return null;
  }
  const trace = parseModelTrace(input.trace);
  return {
    organizationId: input.organizationId,
    projectId: input.projectId,
    model: input.model,
    messages,
    ...(decision ? { decision } : {}),
    ...(answerProjection ? { answerProjection } : {}),
    ...(typeof input.jsonMode === 'boolean' ? { jsonMode: input.jsonMode } : {}),
    ...(typeof input.temperature === 'number' && Number.isFinite(input.temperature)
      ? { temperature: input.temperature }
      : {}),
    ...(typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens)
      ? { maxTokens: input.maxTokens }
      : {}),
    ...(trace ? { trace } : {}),
  };
}

function parseModelTrace(value: unknown): GatewayModelTraceWire | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const trace = value as Partial<GatewayModelTraceWire>;
  if (
    typeof trace.traceId !== 'string' ||
    !trace.traceId ||
    typeof trace.parentSpanId !== 'string' ||
    !trace.parentSpanId
  ) {
    return undefined;
  }
  const purpose =
    trace.purpose === 'memory' || trace.purpose === 'guardrail' ? trace.purpose : undefined;
  return {
    traceId: trace.traceId,
    parentSpanId: trace.parentSpanId,
    ...(purpose ? { purpose } : {}),
  };
}

function normalizeModelTrace(trace: GatewayModelTraceWire): {
  traceId: string;
  parentSpanId: string;
  purpose: 'guardrail' | 'memory';
} {
  return {
    traceId: trace.traceId,
    parentSpanId: trace.parentSpanId,
    purpose: trace.purpose ?? 'guardrail',
  };
}

function parseGatewayDefaultDecisionModelServiceRequest(
  value: unknown,
): { organizationId: string; projectId: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as { organizationId?: unknown; projectId?: unknown };
  return typeof input.organizationId === 'string' && typeof input.projectId === 'string'
    ? { organizationId: input.organizationId, projectId: input.projectId }
    : null;
}

function isGatewayModelMessage(value: unknown): value is GatewayModelMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const message = value as Partial<GatewayModelMessage>;
  return (
    (message.role === 'system' || message.role === 'user' || message.role === 'assistant') &&
    typeof message.content === 'string'
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function backgroundTaskDispatcher(
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): (task: Promise<void>) => void {
  if (ctx && typeof ctx.waitUntil === 'function') {
    return (task) => ctx.waitUntil(task);
  }
  return (task) => {
    void task.catch((error) => {
      console.error('[gateway-runtime-service] detached background task failed', error);
    });
  };
}
