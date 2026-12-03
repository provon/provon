import { GUARDRAIL_STATE } from './state.js';
import { describe, expect, it } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { createGatewayOutputGuardrailPlugin } from './output.js';
import { GATEWAY_PLUGIN_STATE } from '../state.js';

function makeCtx(bodyText: string): GatewayPipelineContext {
  const ctx = {
    path: '/chat/completions',
    requestId: 'req_block',
    startedAtMs: 1_000,
    attempts: [],
    state: new Map(),
  } as unknown as GatewayPipelineContext;
  ctx.state.set(GATEWAY_PLUGIN_STATE.observability, { guardrails: { mode: 'enforce' } });
  ctx.state.set(GATEWAY_PLUGIN_STATE.responseTelemetry, {
    requestSummary: { guardrailMode: 'enforce' },
  });
  ctx.parsedRequest = { body: {}, bodyText } as never;
  return ctx;
}

function makeInput(): GatewayServiceRequestInput {
  return {
    now: () => 1_500,
    opts: {
      plugins: [
        {
          id: 'provon.guard.secret-leak',
          enabled: true,
          config: { action: 'block', directions: ['output'] },
        },
      ],
    },
    maxResponseCaptureBytes: 65_536,
  } as unknown as GatewayServiceRequestInput;
}

describe('output guardrail block usage settlement', () => {
  it('leaves decision responses untouched instead of blocking an unsupported endpoint', async () => {
    const bodyText = JSON.stringify({
      model: 'd1.2',
      answers: { urgent: { type: 'noul', noul: 0.93 } },
      usage: { input_tokens: 42, output_tokens: 0 },
    });
    const ctx = makeCtx(bodyText);
    ctx.path = '/decisions';
    ctx.response = new Response(bodyText, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const plugin = createGatewayOutputGuardrailPlugin(makeInput());

    await plugin.phases.response_transform!(ctx);

    expect(ctx.response!.status).toBe(200);
    expect(await ctx.response!.text()).toBe(bodyText);
    expect(ctx.state.get(GUARDRAIL_STATE.blockUsage)).toBeUndefined();
  });

  it('stashes upstream usage numbers only when a real upstream attempt exists', async () => {
    const bodyText = JSON.stringify({
      id: 'chatcmpl_x',
      choices: [{ message: { content: 'sk-abcdefghijklmnopqrstuvwxyz123456' } }],
      usage: { prompt_tokens: 10, completion_tokens: 20 },
    });

    // Cache-hit path: no ctx.execution. No upstream was consumed, so nothing
    // may be stashed for settlement.
    const ctxNoExecution = makeCtx(bodyText);
    ctxNoExecution.response = new Response(bodyText, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const plugin = createGatewayOutputGuardrailPlugin(makeInput());
    await plugin.phases.response_transform!(ctxNoExecution);
    expect(ctxNoExecution.response!.status).toBe(409);
    expect(ctxNoExecution.state.get(GUARDRAIL_STATE.blockUsage)).toBeUndefined();

    // Real-upstream path: usage numbers are stashed from the attempt provider.
    const ctxWithExecution = makeCtx(bodyText);
    ctxWithExecution.execution = {
      attempt: { provider: 'openai' },
    } as never;
    ctxWithExecution.response = new Response(bodyText, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    await plugin.phases.response_transform!(ctxWithExecution);
    expect(ctxWithExecution.response!.status).toBe(409);
    expect(ctxWithExecution.state.get(GUARDRAIL_STATE.blockUsage)).toMatchObject({
      inputTokens: 10,
      outputTokens: 20,
    });
  });
});
