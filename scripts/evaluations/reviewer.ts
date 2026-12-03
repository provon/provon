import type { GatewayUpstreamResolver } from '@provon/gateway/routing/types';
// Model reviewer + gateway runtime are imported lazily (dynamic import) so a
// mock-only run never pulls the heavy gateway module graph. These type-only
// imports are erased at runtime.
import type { ModelSignalReviewer } from '../../packages/api/src/diagnostics/model-signal-reviewer.ts';
import type { GatewayModelInvoker } from '../../packages/api/src/gateway/runtime/model-invoker.ts';
import type { SignalReviewer } from '../../packages/diagnostics/src/review/schema.ts';
import { TieredSignalReviewer } from './tiered-reviewer.js';
import { args } from './args.js';

// Fixed benchmark org/project ids reported on review requests.
export const BENCHMARK_ORGANIZATION_ID = 'orgbenchmark';
export const BENCHMARK_PROJECT_ID = 'projectbenchmark';

export async function createModelSignalReviewer(apiKey: string): Promise<SignalReviewer<string>> {
  const modelInvoker = await createGatewayReviewInvoker(apiKey);
  const full = await createReviewerForModel(modelInvoker, args.reviewModel!);
  // Without a configured fast model, a single full pass behaves as before.
  if (!args.reviewFastModel) return full;
  const fast = await createReviewerForModel(modelInvoker, args.reviewFastModel);
  // Internal fast -> full escalation within a budget; the caller sees one review.
  return new TieredSignalReviewer({ fast, full });
}

async function createReviewerForModel(
  modelInvoker: GatewayModelInvoker,
  model: string,
): Promise<ModelSignalReviewer> {
  // Lazy: only reached when a real model review backend is selected. This keeps
  // the gateway module graph out of mock-mode and no-key runs.
  const { ModelSignalReviewer: ModelSignalReviewerImpl } =
    await import('../../packages/api/src/diagnostics/model-signal-reviewer.ts');
  return new ModelSignalReviewerImpl({
    modelInvoker,
    defaultModel: model,
    temperature: 0,
    maxTokens: args.reviewMaxTokens,
    projectOrganizations: {
      resolveOrganizationId: async () => BENCHMARK_ORGANIZATION_ID,
    },
  });
}

async function createGatewayReviewInvoker(apiKey: string): Promise<GatewayModelInvoker> {
  const { createGatewayInvokeDepsFromRoutes } =
    await import('../../packages/api/src/gateway/runtime/invoker-deps.ts');
  const { GatewayModelInvoker: GatewayModelInvokerImpl } =
    await import('../../packages/api/src/gateway/runtime/model-invoker.ts');
  const upstreamResolver: GatewayUpstreamResolver = ({ provider, authType }) => {
    if (provider !== 'deepseek') return null;
    if (authType && authType !== 'byok') return null;
    return {
      provider: 'deepseek',
      apiKey,
      authType: 'byok',
      ...(args.modelBaseUrl ? { baseUrl: args.modelBaseUrl } : {}),
      timeoutMs: args.modelTimeoutMs,
      targetId: 'atd-deepseek',
      target: {
        id: 'atd-deepseek',
        displayName: 'ATD DeepSeek',
        provider: 'deepseek',
        enabled: true,
        priority: 0,
        updatedAt: 0,
      },
      credential: {
        id: 'atd-deepseek-primary',
        fingerprint: 'atd-deepseek-primary',
        enabled: true,
        priority: 0,
        updatedAt: 0,
      },
    };
  };
  return new GatewayModelInvokerImpl(
    createGatewayInvokeDepsFromRoutes({
      upstreamResolver,
      runBackgroundTask: (task) => task.catch(() => undefined),
    }),
  );
}
