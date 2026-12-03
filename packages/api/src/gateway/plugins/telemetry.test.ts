import { describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { settleOrCancelGatewayUsageReservations } from '../runtime/admission.js';
import { responseWithGatewayTelemetrySampling, writeGatewayTelemetry } from '../runtime/invoker.js';
import { createGatewayTelemetryPlugin, type GatewayResponseTelemetryState } from './telemetry.js';
import { GATEWAY_PLUGIN_STATE } from './state.js';
import {
  GUARDRAIL_STATE,
  appendGuardrailDecision,
  registerGuardrailObservation,
} from './guardrails/state.js';

vi.mock('../runtime/admission.js', () => ({
  settleOrCancelGatewayUsageReservations: vi.fn(async () => undefined),
}));
vi.mock('../runtime/invoker.js', () => ({
  actualGatewayCostUsd: vi.fn(() => 0.01),
  actualGatewayTokens: vi.fn(() => 30),
  responseWithoutBody: (response: Response) =>
    new Response(null, { status: response.status, headers: response.headers }),
  responseWithGatewayTelemetrySampling: vi.fn(({ response }) => response),
  writeGatewayTelemetry: vi.fn(async () => undefined),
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

function telemetryContext(gatewayModel = 'gpt-4.1') {
  const ctx = makePluginContext({ response: new Response(null, { status: 200 }) });
  ctx.execution = { attempt: { gatewayModel } } as never;
  const telemetry = {
    organizationId: ctx.requestContext!.organizationId,
    traceCapture: { mode: 'off' },
    requestSummary: { id: ctx.requestId, upstreamAuthType: 'byok', stream: false },
    responseShape: 'openai',
    attemptSpans: [],
    usageReservations: [],
    loadPricingModels: vi.fn(async () => undefined),
  } as unknown as GatewayResponseTelemetryState;
  ctx.state.set(GATEWAY_PLUGIN_STATE.responseTelemetry, telemetry);
  return { ctx, telemetry };
}

describe('createGatewayTelemetryPlugin', () => {
  it('does not record telemetry writes from optional trace capture for either BYOK or official requests', async () => {
    const input = makePluginInput();
    await createGatewayTelemetryPlugin(input).phases.settle!(telemetryContext().ctx);
    await createGatewayTelemetryPlugin(input).phases.settle!(
      telemetryContext('provon/deepseek-flash').ctx,
    );
    expect(writeGatewayTelemetry).not.toHaveBeenCalled();
  });
  it('settles stashed upstream usage after a block and waits for audit observations before writing', async () => {
    const background: Promise<void>[] = [];
    const input = makePluginInput({ runBackgroundTask: (task) => background.push(task) });
    const { ctx, telemetry } = telemetryContext();
    telemetry.usageReservations = [{ id: 'reservation' }] as never;
    ctx.response = new Response(null, { status: 409 });
    ctx.state.set(GUARDRAIL_STATE.blockUsage, { inputTokens: 10, outputTokens: 20 });
    let finishObservation!: () => void;
    registerGuardrailObservation(
      ctx,
      new Promise<void>((resolve) => {
        finishObservation = resolve;
      }),
    );
    vi.mocked(writeGatewayTelemetry).mockImplementationOnce(async (args) => {
      await args.onResponseSummary!({ status: 409 } as never);
    });
    await createGatewayTelemetryPlugin(input).phases.settle!(ctx);
    expect(background).toHaveLength(1);
    expect(settleOrCancelGatewayUsageReservations).not.toHaveBeenCalled();
    appendGuardrailDecision(ctx, {
      pluginId: 'provon.guard.semantic',
      action: 'audit',
      direction: 'output',
      category: 'test',
    });
    finishObservation();
    await Promise.all(background);
    expect(telemetry.requestSummary.guardrailDecisions).toHaveLength(1);
    expect(settleOrCancelGatewayUsageReservations).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 409,
        actuals: { requests: 1, tokens: 30, cost_usd: 0.01 },
      }),
    );
  });
  it('waits for observations appended by an in-flight audit before final settlement', async () => {
    const background: Promise<void>[] = [];
    const input = makePluginInput({
      runBackgroundTask: (task) => {
        background.push(task);
      },
    });
    const { ctx, telemetry } = telemetryContext();
    telemetry.usageReservations = [{ id: 'reservation' }] as never;
    let finishRead!: () => void;
    let finishReview!: () => void;
    const review = new Promise<void>((resolve) => {
      finishReview = () => {
        appendGuardrailDecision(ctx, {
          pluginId: 'provon.guard.semantic',
          action: 'audit',
          direction: 'output',
        });
        resolve();
      };
    });
    registerGuardrailObservation(
      ctx,
      new Promise<void>((resolve) => {
        finishRead = () => {
          registerGuardrailObservation(ctx, review);
          resolve();
        };
      }),
    );
    let settled = false;
    vi.mocked(writeGatewayTelemetry).mockImplementationOnce(async (args) => {
      await args.onResponseSummary!({ status: 200 } as never);
      settled = true;
    });
    await createGatewayTelemetryPlugin(input).phases.settle!(ctx);
    finishRead();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    finishReview();
    await Promise.all(background);
    expect(settled).toBe(true);
    expect(telemetry.requestSummary.guardrailDecisions).toHaveLength(1);
  });
  it('wraps streaming responses without eagerly consuming them when settlement is needed', async () => {
    const input = makePluginInput();
    const { ctx, telemetry } = telemetryContext();
    telemetry.usageReservations = [{ id: 'reservation' }] as never;
    telemetry.requestSummary.stream = true;
    ctx.response = new Response('data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
    await createGatewayTelemetryPlugin(input).phases.settle!(ctx);
    expect(responseWithGatewayTelemetrySampling).toHaveBeenCalledOnce();
    expect(await ctx.response!.text()).toBe('data: [DONE]\n\n');
  });
});
