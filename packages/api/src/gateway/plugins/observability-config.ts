import type { GatewayPlugin } from '@provon/gateway/request/pipeline';
import { GATEWAY_PLUGIN_STATE } from './state.js';
import { GUARDRAIL_STATE } from './guardrails/state.js';
import type { ComposedGatewayObservabilitySettings } from '../settings/document.js';

/** Publish project-owned settings without deployment-level capture overrides. */
export function createGatewayObservabilityConfigPlugin(): GatewayPlugin {
  return {
    id: 'provon.observability-config',
    category: 'observability',
    version: 1,
    priority: 760,
    phases: {
      preflight: async (ctx) => {
        // The runtime snapshot is gateway-typed; the API composition attaches the
        // guardrail slice to the same observability object at runtime.
        const observability = ctx.runtimeSnapshot?.observability as
          | ComposedGatewayObservabilitySettings
          | undefined;
        ctx.state.set(GATEWAY_PLUGIN_STATE.observability, observability ?? null);
        ctx.state.set(GUARDRAIL_STATE.mode, observability?.guardrails?.mode ?? 'off');
      },
    },
  };
}
