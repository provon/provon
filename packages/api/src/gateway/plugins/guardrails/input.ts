import { evaluateInputGuardrails, type InputGuardrailResult } from '@provon/guardrails/input';
import { blockingGuardrailDecision } from '@provon/guardrails/decision';
import { isDecisions } from '@provon/gateway/providers/endpoints';
import type { GatewayPipelineContext, GatewayPlugin } from '@provon/gateway/request/pipeline';
import { parseGatewayRequest } from '@provon/gateway/request/parse';
import { responseEndpointFromPath } from '@provon/gateway/request/response-endpoint';
import type { ComposedGatewayObservabilitySettings } from '../../settings/document.js';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { gatewayParsedRequest } from '../parsed-request.js';
import { GATEWAY_PLUGIN_STATE, stateValue } from '../state.js';
import {
  appendGuardrailCheck,
  appendGuardrailDecision,
  configuredGuardrailPlugins,
  guardrailDecisionsOf,
  valueReplacerFor,
  redactionVault,
  registerGuardrailObservation,
  registerSlowGateEntry,
} from './state.js';
import { guardrailVerdictCache } from './verdict-cache.js';
import { resolveCheckerContextWindow } from './checker-model.js';
import { guardrailModelCapabilitiesFor } from './model-capabilities.js';

/** Single input integration: no rule kinds, checker classes or policy-specific branches. */
export function createGatewayInputGuardrailPlugin(
  input: GatewayServiceRequestInput,
): GatewayPlugin {
  return {
    id: 'provon.guard.input',
    category: 'guardrail',
    version: 1,
    priority: 700,
    phases: {
      preflight: async (ctx) => {
        // Decision requests are typed question/answer payloads, not chat
        // messages. Content guardrails do not project their state yet, so they
        // stay out of the request path instead of failing closed.
        if (isDecisions(ctx.path)) return;
        const config = stateValue<ComposedGatewayObservabilitySettings | null>(
          ctx,
          GATEWAY_PLUGIN_STATE.observability,
        )?.guardrails;
        if (
          !config ||
          config.mode === 'off' ||
          blockingGuardrailDecision(guardrailDecisionsOf(ctx))
        )
          return;
        const modelCapabilities = guardrailModelCapabilitiesFor(input, ctx);
        const result = await evaluateInputGuardrails({
          config,
          rules: configuredGuardrailPlugins(input, ctx),
          bodyText: ctx.requestBodyText,
          body: gatewayParsedRequest(input, ctx).body,
          endpoint: responseEndpointFromPath(ctx.path),
          vault: redactionVault(ctx),
          valueReplacer: await valueReplacerFor(input, ctx),
          ...modelCapabilities,
          verdictCache: guardrailVerdictCache(
            JSON.stringify([ctx.requestContext?.organizationId, ctx.requestContext?.projectId]),
          ),
          resolveContextWindow: (model) => resolveCheckerContextWindow(input, ctx, model),
          signal: ctx.request.signal,
          onCheck: (record) => appendGuardrailCheck(ctx, record),
          now: input.now,
          parallelChecks: config.parallelChecks === true,
        });
        applyResult(input, ctx, result);
        if (result.gate)
          registerSlowGateEntry(ctx, {
            source: 'guardrails',
            promise: result.gate.then((outcome) => {
              applyResult(input, ctx, outcome);
              return {
                blocked: !!outcome.blockingDecision,
                ...(outcome.blockingDecision ? { decision: outcome.blockingDecision } : {}),
              };
            }),
          });
      },
    },
  };
}
function applyResult(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
  result: InputGuardrailResult,
): void {
  result.decisions.forEach((decision) => appendGuardrailDecision(ctx, decision));
  if (result.bodyText !== ctx.requestBodyText) {
    ctx.requestBodyText = result.bodyText;
    ctx.requestBodyBytes = new TextEncoder().encode(result.bodyText);
    ctx.parsedRequest = parseGatewayRequest({
      bodyText: result.bodyText,
      path: ctx.path,
      requestUrl: ctx.request.url,
      providerRegistry: input.opts.providerRegistry,
      knownProviderIds: ctx.runtimeSnapshot?.targets.map((target) => target.provider),
    });
  }
  for (const observation of result.observations) {
    const task = observation.then((decisions) => {
      decisions.forEach((decision) => appendGuardrailDecision(ctx, decision));
    });
    registerGuardrailObservation(ctx, task);
    input.runBackgroundTask?.(task);
  }
}
