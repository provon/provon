import {
  extractGatewayContextAttributes,
  resolveGatewayTraceId,
} from '@provon/gateway/request/context';
import type { GatewayPipelineContext, GatewayPlugin } from '@provon/gateway/request/pipeline';
import type { HandleGatewayRequestInput } from './dependencies.js';
import { gatewayParsedRequest } from '../plugins/parsed-request.js';
import { GUARDRAIL_STATE } from '../plugins/guardrails/state.js';
import { combineAbortSignals } from '../plugins/abort-signals.js';

export async function executeGatewayAttempts(
  input: HandleGatewayRequestInput,
  ctx: GatewayPipelineContext,
  plugins: readonly GatewayPlugin[],
): Promise<void> {
  const requestContext = ctx.requestContext;
  if (!requestContext) throw new Error('Gateway request context is not available');
  ctx.execution = await input.executor.execute({
    attempts: ctx.attempts,
    request: ctx.request,
    requestBodyText: ctx.requestBodyText,
    ...(ctx.requestBodyBytes ? { requestBodyBytes: ctx.requestBodyBytes } : {}),
    method: ctx.request.method,
    bodyAllowed: !['GET', 'HEAD'].includes(ctx.request.method.toUpperCase()),
    requestId: ctx.requestId,
    organizationId: requestContext.organizationId,
    projectId: requestContext.projectId,
    traceId: resolveGatewayTraceId(ctx.request.headers, ctx.requestId),
    parentSpanId: ctx.requestId,
    contextAttributes: extractGatewayContextAttributes(ctx.request.headers),
    pipelineContext: ctx,
    attemptPlugins: plugins,
    loadPricingModels: () =>
      input.opts.loadPricingModels?.(ctx, input) ?? Promise.resolve(undefined),
    parsedRequest: gatewayParsedRequest(input, ctx),
    deadlineMs: ctx.startedAtMs + input.gatewayRequestTimeoutMs,
    clientSignal: combineAbortSignals(
      ctx.request.signal,
      (ctx.state.get(GUARDRAIL_STATE.gateAbort) as AbortController | undefined)?.signal ?? null,
    ),
    runBackgroundTask: input.runBackgroundTask,
  });
}
