import { describe, expect, it } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayAttempt } from '@provon/gateway/attempt/types';
import { createGatewayGuardrailAdmissionPlugin } from './guardrail-admission.js';
import { appendGuardrailDecision } from './guardrails/state.js';

const TEST_ORG_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

function makeAttempt(provider = 'openai'): GatewayAttempt {
  return {
    index: 0,
    source: 'route',
    authType: 'byok',
    provider,
    upstream: { provider, apiKey: 'test-key', authType: 'byok' },
    requestedModel: null,
    gatewayModel: null,
    upstreamModel: null,
    path: '/chat/completions',
    priority: 0,
    circuitKey: `${provider}:byok`,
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

describe('createGatewayGuardrailAdmissionPlugin', () => {
  it('responds before execution after a blocking input decision', async () => {
    const ctx = makePluginContext({ attempts: [makeAttempt()] });
    appendGuardrailDecision(ctx, {
      pluginId: 'provon.guard.pii',
      action: 'block',
      direction: 'input',
      category: 'test',
    });
    const result = await createGatewayGuardrailAdmissionPlugin().phases.upstream_select!(ctx);
    expect(result).toMatchObject({ kind: 'respond', response: { status: 409 } });
    expect(ctx.execution?.upstreamUrl).toBe('');
  });
  it('does not block a audit decision', async () => {
    const ctx = makePluginContext();
    expect(
      await createGatewayGuardrailAdmissionPlugin().phases.upstream_select!(ctx),
    ).toBeUndefined();
  });
});
