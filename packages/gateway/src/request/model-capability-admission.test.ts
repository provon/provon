import { describe, expect, it } from 'vitest';
import { createModelCapabilityAdmissionPlugin } from './model-capability-admission.js';
import type { GatewayPipelineContext, GatewayPluginResult } from './pipeline.js';

const caps = { inputCapTokens: 2000, outputCapTokens: 512 };

function context(body: unknown): GatewayPipelineContext {
  return {
    request: new Request('https://gateway.test/v1/chat/completions', { method: 'POST' }),
    path: '/chat/completions',
    requestId: 'req_test',
    startedAtMs: 1000,
    requestBodyText: typeof body === 'string' ? body : JSON.stringify(body),
    attempts: [],
    state: new Map(),
  };
}

async function admit(body: unknown) {
  const ctx = context(body);
  const plugin = createModelCapabilityAdmissionPlugin({
    resolveCaps: (model) => (model === 'provon/deepseek-flash' ? caps : null),
  });
  const result = (await plugin.phases.request_transform!(ctx)) as GatewayPluginResult;
  return { ctx, result };
}

async function deniedCode(body: unknown) {
  const { result } = await admit(body);
  if (!result || result.kind !== 'respond') return null;
  return ((await result.response.json()) as { error: { code: string } }).error.code;
}

const official = (extra: Record<string, unknown> = {}) => ({
  model: 'provon/deepseek-flash',
  messages: [{ role: 'user', content: 'hello' }],
  ...extra,
});

describe('createModelCapabilityAdmissionPlugin', () => {
  it('leaves requests for models it does not serve untouched', async () => {
    const body = {
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: [{ type: 'image_url' }] }],
    };
    const { ctx, result } = await admit(body);
    expect(result).toBeUndefined();
    expect(ctx.requestBodyText).toBe(JSON.stringify(body));
  });

  it('defaults to the output cap with a single max_tokens field and refreshes the parsed request', async () => {
    const { ctx, result } = await admit(official());
    expect(result).toBeUndefined();
    const body = JSON.parse(ctx.requestBodyText) as Record<string, unknown>;
    expect(body['max_tokens']).toBe(512);
    expect(body).not.toHaveProperty('max_completion_tokens');
    expect(ctx.parsedRequest?.metadata.requestModel).toBe('provon/deepseek-flash');
    expect(new TextDecoder().decode(ctx.requestBodyBytes)).toBe(ctx.requestBodyText);
  });

  it('keeps the caller vocabulary when max_completion_tokens is used', async () => {
    const { ctx } = await admit(official({ max_completion_tokens: 100 }));
    const body = JSON.parse(ctx.requestBodyText) as Record<string, unknown>;
    expect(body['max_completion_tokens']).toBe(100);
    expect(body).not.toHaveProperty('max_tokens');
  });

  it('forces stream usage so streamed calls can be settled', async () => {
    const { ctx } = await admit(official({ stream: true, stream_options: { foo: 1 } }));
    expect(JSON.parse(ctx.requestBodyText).stream_options).toEqual({ foo: 1, include_usage: true });
  });

  it('rejects an unparseable body that names an managed model', async () => {
    expect(await deniedCode('{"model":"provon/deepseek-flash",')).toBe('bad_json');
  });

  it.each([
    ['conflicting_output_limits', official({ max_tokens: 10, max_completion_tokens: 20 })],
    ['output_exceeds_cap', official({ max_tokens: 513 })],
    ['output_exceeds_cap', official({ max_tokens: 0 })],
    ['input_exceeds_cap', official({ messages: [{ role: 'user', content: 'x'.repeat(8000) }] })],
    [
      'multimodal_not_supported',
      official({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: {} }] }] }),
    ],
  ])('denies %s', async (code, body) => {
    expect(await deniedCode(body)).toBe(code);
  });

  it('admits text content parts', async () => {
    const { result } = await admit(
      official({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }),
    );
    expect(result).toBeUndefined();
  });
});
