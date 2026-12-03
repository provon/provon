import { describe, expect, it } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import {
  appendGuardrailDecision,
  guardrailDecisionsOf,
  guardrailMode,
  registerGuardrailObservation,
  GUARDRAIL_STATE,
} from './state.js';

const TEST_ORG_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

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

describe('guardrail request state', () => {
  it('preserves decision order and registered observation promises', () => {
    const ctx = makePluginContext();
    expect(guardrailMode(ctx)).toBe('off');
    const first = {
      pluginId: 'one',
      action: 'audit' as const,
      direction: 'input' as const,
      category: 'test',
    };
    const second = { ...first, pluginId: 'two' };
    appendGuardrailDecision(ctx, first);
    appendGuardrailDecision(ctx, second);
    expect(guardrailDecisionsOf(ctx)).toEqual([first, second]);
    const task = Promise.resolve();
    registerGuardrailObservation(ctx, task);
    expect(ctx.state.get(GUARDRAIL_STATE.observations)).toEqual([task]);
  });
});
