import {
  GATEWAY_ATTEMPT_PHASES,
  GATEWAY_STREAM_PHASES,
  GatewayPipeline,
  type GatewayAttemptPipelineContext,
  type GatewayPipelineContext,
  type GatewayPlugin,
  type GatewayStreamChunkContext,
} from '../request/pipeline.js';

const ATTEMPT_PIPELINE_STATE = 'gateway.executor.attempt_pipeline';
const STREAM_PIPELINE_STATE = 'gateway.executor.stream_pipeline';
const HAS_STREAM_PLUGINS_STATE = 'gateway.executor.has_stream_plugins';

interface GatewayAttemptPipelineSource {
  attemptPlugins?: readonly GatewayPlugin[];
  pipelineContext?: GatewayPipelineContext;
}

export function attemptPhasePipeline(
  input: GatewayAttemptPipelineSource,
): GatewayPipeline<GatewayAttemptPipelineContext> | null {
  if (!input.attemptPlugins?.length) return null;
  const state = input.pipelineContext?.state;
  const cached = state?.get(ATTEMPT_PIPELINE_STATE);
  if (cached instanceof GatewayPipeline) {
    return cached as GatewayPipeline<GatewayAttemptPipelineContext>;
  }
  const pipeline = new GatewayPipeline<GatewayAttemptPipelineContext>({
    plugins: input.attemptPlugins as readonly GatewayPlugin<GatewayAttemptPipelineContext>[],
    phases: GATEWAY_ATTEMPT_PHASES,
  });
  state?.set(ATTEMPT_PIPELINE_STATE, pipeline);
  return pipeline;
}

export function streamPhasePipeline(
  input: GatewayAttemptPipelineSource,
): GatewayPipeline<GatewayStreamChunkContext> | null {
  if (!input.attemptPlugins?.length) return null;
  const state = input.pipelineContext?.state;
  const cached = state?.get(STREAM_PIPELINE_STATE);
  if (cached instanceof GatewayPipeline) {
    return cached as GatewayPipeline<GatewayStreamChunkContext>;
  }
  const pipeline = new GatewayPipeline<GatewayStreamChunkContext>({
    plugins: input.attemptPlugins as readonly GatewayPlugin<GatewayStreamChunkContext>[],
    phases: GATEWAY_STREAM_PHASES,
  });
  state?.set(STREAM_PIPELINE_STATE, pipeline);
  return pipeline;
}

export function hasStreamPlugins(input: GatewayAttemptPipelineSource): boolean {
  if (!input.attemptPlugins?.length) return false;
  const state = input.pipelineContext?.state;
  const cached = state?.get(HAS_STREAM_PLUGINS_STATE);
  if (typeof cached === 'boolean') return cached;
  const value = input.attemptPlugins.some((plugin) =>
    GATEWAY_STREAM_PHASES.some((phase) => Boolean(plugin.phases[phase])),
  );
  state?.set(HAS_STREAM_PLUGINS_STATE, value);
  return value;
}
