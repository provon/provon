import { describe, expect, it } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import {
  requireGatewayExecution,
  requireGatewayRequestContext,
  setUsageReservations,
  usageReservations,
  stateValue,
  GATEWAY_PLUGIN_STATE,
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

describe('pipeline request state', () => {
  it('requires request context and execution rather than silently fabricating them', () => {
    const ctx = makePluginContext();
    expect(requireGatewayRequestContext(ctx)).toBe(ctx.requestContext);
    expect(() => requireGatewayExecution(ctx)).toThrow('execution result is not available');
    ctx.requestContext = undefined;
    expect(() => requireGatewayRequestContext(ctx)).toThrow('request context is not available');
  });

  it('reads and replaces usage reservations without duplicating state', () => {
    const ctx = makePluginContext();
    expect(usageReservations(ctx)).toEqual([]);
    const reservations = [{ id: 'reservation-test' }] as never;
    setUsageReservations(ctx, reservations);
    expect(usageReservations(ctx)).toBe(reservations);
    expect(stateValue(ctx, GATEWAY_PLUGIN_STATE.usageReservations)).toBe(reservations);
    setUsageReservations(ctx, []);
    expect(usageReservations(ctx)).toEqual([]);
  });
});
