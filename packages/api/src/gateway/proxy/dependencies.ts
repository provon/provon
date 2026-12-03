import type { RequestContext } from '@provon/auth/request-context';
import type {
  GatewayAttemptExecutor,
  GatewayAttemptExecutorOptions,
} from '@provon/gateway/attempt/executor';
import type { GatewayPipelineContext, GatewayPlugin } from '@provon/gateway/request/pipeline';
import type { GatewayRoutingResolver } from '@provon/gateway/routing/resolve';
import type {
  GatewayProjectRuntimeResolver,
  GatewayUpstreamResolver,
} from '@provon/gateway/routing/types';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { OpenAIModelList } from '@provon/gateway/openai-api/models';
import type { ModelPrice } from '@provon/model-pricing/types';

/** HTTP invocation only. Business services are captured by the caller's plugins. */
export interface GatewayProxyRoutesOptions {
  resolveRequestContext(
    ctx: GatewayPipelineContext,
    input: HandleGatewayRequestInput,
  ): Promise<RequestContext | Response>;
  projectRuntimeResolver?: GatewayProjectRuntimeResolver;
  upstreamResolver: GatewayUpstreamResolver;
  routingResolver?: GatewayRoutingResolver;
  providerRegistry?: GatewayProviderRegistry;
  listModels(
    ctx: GatewayPipelineContext,
  ): OpenAIModelList | Response | Promise<OpenAIModelList | Response>;
  createPlugins?(
    input: HandleGatewayRequestInput,
    ctx: GatewayPipelineContext,
  ): readonly GatewayPlugin[];
  loadPricingModels?(
    ctx: GatewayPipelineContext,
    input: HandleGatewayRequestInput,
  ): Promise<readonly ModelPrice[] | undefined>;
  /** Exact unified paths and methods. Omitted mounts all HTTP Gateway endpoints. */
  endpoints?: readonly { path: string; method: string }[];
  executorOptions?: GatewayAttemptExecutorOptions;
  maxBodyBytes?: number;
  maxJsonBodyBytes?: number;
  gatewayRequestTimeoutMs?: number;
  now?: () => number;
  generateRequestId?: () => string;
  runBackgroundTask?: (task: Promise<void>) => void;
}

export interface HandleGatewayRequestInput {
  opts: GatewayProxyRoutesOptions;
  executor: GatewayAttemptExecutor;
  now: () => number;
  generateRequestId: () => string;
  maxBodyBytes: number;
  maxJsonBodyBytes: number;
  gatewayRequestTimeoutMs: number;
  runBackgroundTask: (task: Promise<void>) => void;
  path: string;
  request: Request;
}
