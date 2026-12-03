import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayProjectRuntimeResolver } from '@provon/gateway/routing/types';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { requireGatewayRequestContext, stateValue } from '../state.js';
import { GUARDRAIL_STATE } from './state.js';
import { modelContextWindow } from '@provon/gateway/routing/model-context-window';
/**
 * Resolves the checker model's context window (tokens) from the tenant runtime
 * snapshot, matching the admin-configured `modelReference` exactly against each
 * enabled target's model binding gatewayModelId. Cached per request so the
 * output direction does not re-resolve. `null` = no window known.
 */
export async function resolveCheckerContextWindow(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
  modelReference: string,
): Promise<number | null> {
  const windows =
    stateValue<Map<string, number | null>>(ctx, GUARDRAIL_STATE.checkerContextWindows) ??
    new Map<string, number | null>();
  const model = modelReference.trim();
  if (windows.has(model)) return windows.get(model)!;

  const resolver = input.opts.projectRuntimeResolver as GatewayProjectRuntimeResolver | undefined;
  let windowTokens: number | null = null;
  if (resolver && modelReference) {
    try {
      const snapshot = await resolver({
        requestContext: requireGatewayRequestContext(ctx),
        path: ctx.path,
        request: ctx.request,
      });
      windowTokens = modelContextWindow(snapshot?.targets ?? [], modelReference);
    } catch {
      windowTokens = null;
    }
  }
  windows.set(model, windowTokens);
  ctx.state.set(GUARDRAIL_STATE.checkerContextWindows, windows);
  return windowTokens;
}
