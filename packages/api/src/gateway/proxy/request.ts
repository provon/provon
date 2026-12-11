import {
  GATEWAY_REQUEST_PHASES,
  GATEWAY_RESPONSE_PHASES,
  GatewayPipeline,
  type GatewayPipelineContext,
  type GatewayPluginPhase,
} from '@provon/gateway/request/pipeline';
import { findOpenAIModel } from '@provon/gateway/openai-api/models';
import { jsonErrorResponse } from '../../http/hono/responses.js';
import { createRequestBodyPlugin } from '../plugins/request-body.js';
import { createGatewayRoutingPlugin } from '../plugins/routing.js';
import { executeGatewayAttemptsWithGate } from './parallel-checks-gate.js';
import type { HandleGatewayRequestInput } from './dependencies.js';

async function createContext(
  input: HandleGatewayRequestInput,
): Promise<GatewayPipelineContext | Response> {
  const ctx: GatewayPipelineContext = {
    request: input.request,
    path: input.path,
    requestId: input.request.headers.get('x-provon-request-id') ?? input.generateRequestId(),
    startedAtMs: input.now(),
    requestBodyText: '',
    attempts: [],
    state: new Map(),
  };
  const identity = await input.opts.resolveRequestContext(ctx, input);
  if (identity instanceof Response) return identity;
  ctx.requestContext = identity;
  return ctx;
}

export async function handleGatewayModelsRequest(
  input: HandleGatewayRequestInput,
  modelId?: string,
): Promise<Response> {
  const ctx = await createContext(input);
  if (ctx instanceof Response) return ctx;
  const snapshot = await input.opts.projectRuntimeResolver?.({
    requestContext: ctx.requestContext!,
    request: ctx.request,
    path: ctx.path,
    runBackgroundTask: input.runBackgroundTask,
  });
  if (snapshot) ctx.runtimeSnapshot = snapshot;
  const models = await input.opts.listModels(ctx);
  if (models instanceof Response) return models;
  if (modelId === undefined) return Response.json(models);
  const model = findOpenAIModel(models, modelId);
  return model
    ? Response.json(model)
    : Response.json(
        {
          error: {
            message: `The model '${modelId}' does not exist or you do not have access to it.`,
            type: 'invalid_request_error',
            param: null,
            code: 'model_not_found',
          },
        },
        { status: 404 },
      );
}

export async function handleGatewayRequest(input: HandleGatewayRequestInput): Promise<Response> {
  const ctx = await createContext(input);
  if (ctx instanceof Response) return ctx;
  const plugins = [
    createRequestBodyPlugin(input),
    createGatewayRoutingPlugin(input),
    ...(input.opts.createPlugins?.(input, ctx) ?? []),
  ];
  let pipeline = new GatewayPipeline({
    plugins,
    phases: [...GATEWAY_REQUEST_PHASES, ...GATEWAY_RESPONSE_PHASES],
  });
  const phases = GATEWAY_REQUEST_PHASES.filter(
    (phase) => phase !== 'request_context' && phase !== 'request_admission',
  );
  try {
    const admitted = await pipeline.runPhase(ctx, 'request_admission');
    if (!admitted) {
      const snapshot = await input.opts.projectRuntimeResolver?.({
        requestContext: ctx.requestContext!,
        request: ctx.request,
        path: ctx.path,
        runBackgroundTask: input.runBackgroundTask,
      });
      if (snapshot) ctx.runtimeSnapshot = snapshot;
      // Project plugins are compiled after its snapshot is available. Admission
      // already owns the reservation in the shared request state.
      const configured = [
        ...plugins.slice(0, 2),
        ...(input.opts.createPlugins?.(input, ctx) ?? []),
      ];
      pipeline = new GatewayPipeline({
        plugins: configured,
        phases: [...GATEWAY_REQUEST_PHASES, ...GATEWAY_RESPONSE_PHASES],
      });
      return await executeRequest(input, ctx, configured, pipeline, phases);
    }
    return await completeResponse(ctx, pipeline);
  } catch (error) {
    ctx.completion = 'platform_error';
    ctx.response = jsonErrorResponse(500, 'GATEWAY_REQUEST_FAILED', 'Gateway request failed');
    await pipeline.runPhase(ctx, 'settle').catch(() => undefined);
    await pipeline.runPhase(ctx, 'request_complete').catch(() => undefined);
    throw error;
  }
}

async function executeRequest(
  input: HandleGatewayRequestInput,
  ctx: GatewayPipelineContext,
  plugins: readonly import('@provon/gateway/request/pipeline').GatewayPlugin[],
  pipeline: GatewayPipeline,
  phases: readonly GatewayPluginPhase[],
): Promise<Response> {
  await runPhases(pipeline, ctx, phases);
  if (!ctx.response && !ctx.execution) {
    await executeGatewayAttemptsWithGate(input, ctx, plugins);
  }
  if (!ctx.response && ctx.execution) ctx.response = ctx.execution.response;
  if (ctx.response) {
    const headers = new Headers(ctx.response.headers);
    headers.delete('content-length');
    headers.set('x-provon-request-id', ctx.requestId);
    // The upstream body keeps its provider model id; expose the requested public
    // alias separately so clients and logs have a stable identifier.
    const requestedModel = ctx.attempts[0]?.requestedModel;
    if (requestedModel) headers.set('x-provon-model', requestedModel);
    ctx.response = new Response(ctx.response.body, {
      status: ctx.response.status,
      statusText: ctx.response.statusText,
      headers,
    });
  }
  return await completeResponse(ctx, pipeline);
}

async function completeResponse(
  ctx: GatewayPipelineContext,
  pipeline: GatewayPipeline,
): Promise<Response> {
  await runPhases(
    pipeline,
    ctx,
    GATEWAY_RESPONSE_PHASES.filter((phase) => phase !== 'request_complete'),
  );
  if (!ctx.response) throw new Error('Gateway pipeline completed without a response');
  const response = ctx.response;
  let finishing: Promise<void> | undefined;
  const finish = (completion: 'completed' | 'platform_error'): Promise<void> => {
    if (finishing) return finishing;
    ctx.completion = ctx.state.get('gateway.request.platform_error')
      ? 'platform_error'
      : completion;
    finishing = pipeline.runPhase(ctx, 'request_complete').then(() => undefined);
    return finishing;
  };
  if (!response.body) {
    await finish('completed');
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          await finish('completed');
          controller.close();
        } else controller.enqueue(chunk.value);
      } catch (error) {
        await finish(
          ctx.state.get('gateway.stream.failure_origin') === 'upstream'
            ? 'completed'
            : 'platform_error',
        ).catch(() => undefined);
        controller.error(error);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
      await finish(
        ctx.state.get('gateway.stream.failure_origin') === 'platform'
          ? 'platform_error'
          : 'completed',
      );
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function runPhases(
  pipeline: GatewayPipeline,
  ctx: GatewayPipelineContext,
  phases: readonly GatewayPluginPhase[],
): Promise<void> {
  for (const phase of phases) if (await pipeline.runPhase(ctx, phase)) return;
}
