import { describe, expect, it } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import type { GatewayObservabilitySettings } from '@provon/gateway/telemetry/types';
import { normalizeGatewayConfig } from '@provon/gateway/settings/schema';
import { createGatewayObservabilityConfigPlugin } from './observability-config.js';
import { GATEWAY_PLUGIN_STATE } from './state.js';
import { GUARDRAIL_STATE } from './guardrails/state.js';

const TEST_ORG_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

function makeRuntimeSnapshot(
  overrides: Partial<GatewayProjectRuntimeSnapshot> = {},
): GatewayProjectRuntimeSnapshot {
  return {
    organizationId: TEST_ORG_ID,
    projectId: TEST_PROJECT_ID,
    enabled: true,
    config: { providers: [] },
    observability: {},
    plugins: [],
    targets: [],
    usagePolicies: [],
    updatedAt: null,
    ...overrides,
  };
}

function makePluginContext(
  overrides: Partial<GatewayPipelineContext> = {},
): GatewayPipelineContext {
  return {
    request: new Request('https://gateway.test/chat/completions'),
    path: '/chat/completions',
    requestId: 'req-plugin',
    startedAtMs: 1000,
    requestBodyText: '',
    attempts: [],
    state: new Map<string, unknown>(),
    requestContext: {
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      actor: {
        type: 'api_key',
        apiKeyId: 'key-plugin',
        apiKeyCapabilities: ['gateway:invoke'],
        apiKeyScope: { type: 'project', orgId: TEST_ORG_ID, projectId: TEST_PROJECT_ID },
        accessState: 'active',
      },
    },
    ...overrides,
  };
}

describe('createGatewayObservabilityConfigPlugin', () => {
  it('publishes the snapshot settings and guardrail mode to their owning state', async () => {
    const observability: GatewayObservabilitySettings = {
      guardrails: { mode: 'audit' },
    };
    const ctx = makePluginContext({ runtimeSnapshot: makeRuntimeSnapshot({ observability }) });
    await createGatewayObservabilityConfigPlugin().phases.preflight!(ctx);
    expect(ctx.state.get(GATEWAY_PLUGIN_STATE.observability)).toBe(observability);
    expect(ctx.state.get(GUARDRAIL_STATE.mode)).toBe('audit');
  });

  it('defaults absent settings to null and off', async () => {
    const ctx = makePluginContext();
    await createGatewayObservabilityConfigPlugin().phases.preflight!(ctx);
    expect(ctx.state.get(GATEWAY_PLUGIN_STATE.observability)).toBeNull();
    expect(ctx.state.get(GUARDRAIL_STATE.mode)).toBe('off');
  });

  it('normalizes an unconfigured project to blocked and failed capture', async () => {
    const config = normalizeGatewayConfig({ providers: [] });
    const ctx = makePluginContext({
      runtimeSnapshot: makeRuntimeSnapshot({
        config,
        observability: config.observability,
      }),
    });
    await createGatewayObservabilityConfigPlugin().phases.preflight!(ctx);
    expect(ctx.state.get(GATEWAY_PLUGIN_STATE.observability)).toEqual({
      traceCapture: {
        mode: 'filtered',
        filters: [{ type: 'blocked_request' }, { type: 'failed_response' }],
        includeModelReviews: true,
      },
    });
  });

  it.each(['off', 'all', 'filtered'] as const)(
    'preserves the project %s policy and filters',
    async (mode) => {
      const observability: GatewayObservabilitySettings = {
        traceCapture: {
          mode,
          ...(mode === 'filtered' ? { filters: [{ type: 'failed_response' as const }] } : {}),
        },
        guardrails: { mode: 'audit' },
      };
      const ctx = makePluginContext({ runtimeSnapshot: makeRuntimeSnapshot({ observability }) });
      await createGatewayObservabilityConfigPlugin().phases.preflight!(ctx);
      expect(ctx.state.get(GATEWAY_PLUGIN_STATE.observability)).toBe(observability);
      expect(ctx.state.get(GUARDRAIL_STATE.mode)).toBe('audit');
    },
  );

  it('reads each project snapshot independently with the same plugin instance', async () => {
    const plugin = createGatewayObservabilityConfigPlugin();
    for (const mode of ['all', 'off', 'filtered', 'all'] as const) {
      const observability: GatewayObservabilitySettings = { traceCapture: { mode } };
      const ctx = makePluginContext({
        runtimeSnapshot: makeRuntimeSnapshot({
          projectId: `project-${mode}`,
          observability,
        }),
      });
      await plugin.phases.preflight!(ctx);
      expect(ctx.state.get(GATEWAY_PLUGIN_STATE.observability)).toBe(observability);
    }
  });
});
