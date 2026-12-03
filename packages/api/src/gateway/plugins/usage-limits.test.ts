import { describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { createGatewayUsageLimitPlugin } from './usage-limits.js';
import { setUsageReservations, usageReservations } from './state.js';
import { appendGuardrailDecision } from './guardrails/state.js';
import { cancelGatewayUsageReservations } from '../runtime/admission.js';
vi.mock('../runtime/admission.js', () => ({
  cancelGatewayUsageReservations: vi.fn(),
  publishGatewayUsageEvent: vi.fn(),
  publishGatewayUsageEvents: vi.fn(),
  reserveGatewayUsageAdmission: vi.fn(),
  settleOrCancelGatewayUsageReservations: vi.fn(),
}));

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

function makePluginInput(
  overrides: Partial<GatewayServiceRequestInput> = {},
): GatewayServiceRequestInput {
  return {
    opts: { upstreamResolver: () => null },
    authResolver: { resolve: async () => makePluginContext().requestContext! },
    executor: new GatewayAttemptExecutor(),
    now: () => 1000,
    generateRequestId: () => 'req-plugin',
    maxBodyBytes: 1024,
    maxJsonBodyBytes: 512,
    maxResponseCaptureBytes: 1024,
    gatewayRequestTimeoutMs: 60000,
    previewBytes: 256,
    runBackgroundTask: () => undefined,
    path: '/chat/completions',
    request: new Request('https://gateway.test/chat/completions'),
    ...overrides,
  };
}

describe('createGatewayUsageLimitPlugin', () => {
  it('releases reservations after resolution failure', async () => {
    const ctx = makePluginContext({ response: new Response('no upstream', { status: 404 }) });
    const reservations = [{ id: 'reservation' }] as never;
    setUsageReservations(ctx, reservations);
    await createGatewayUsageLimitPlugin(makePluginInput()).phases.settle!(ctx);
    expect(cancelGatewayUsageReservations).toHaveBeenCalledWith(
      expect.objectContaining({ reservations, reason: 'upstream_not_configured' }),
    );
    expect(usageReservations(ctx)).toEqual([]);
  });
  it('releases input-block reservations before response telemetry snapshots them', async () => {
    const ctx = makePluginContext();
    const reservations = [{ id: 'block-reservation' }] as never;
    setUsageReservations(ctx, reservations);
    appendGuardrailDecision(ctx, {
      pluginId: 'guard',
      action: 'block',
      direction: 'input',
      category: 'test',
    });
    await createGatewayUsageLimitPlugin(makePluginInput()).phases.upstream_select!(ctx);
    expect(cancelGatewayUsageReservations).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'gateway_guardrail_blocked' }),
    );
    expect(usageReservations(ctx)).toEqual([]);
  });
});
