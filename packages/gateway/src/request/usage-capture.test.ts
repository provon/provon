import { describe, expect, it } from 'vitest';
import { createUsageCapturePlugin } from './usage-capture.js';
import type { GatewayAttemptPipelineContext } from './pipeline.js';

function attemptContext(response: Response, gatewayModel = 'provon/deepseek-flash') {
  return {
    request: new Request('https://gateway.test/v1/chat/completions', { method: 'POST' }),
    path: '/chat/completions',
    requestId: 'req_test',
    startedAtMs: 1000,
    requestBodyText: '',
    attempts: [],
    state: new Map(),
    attempt: { provider: 'deepseek', gatewayModel } as never,
    attemptIndex: 0,
    attemptState: new Map(),
    retryCount: 0,
    upstreamResponse: response,
  } as unknown as GatewayAttemptPipelineContext;
}

const usage = {
  prompt_tokens: 100,
  completion_tokens: 40,
  prompt_tokens_details: { cached_tokens: 30 },
  completion_tokens_details: { reasoning_tokens: 10 },
};
const normalized = { input: 70, cacheRead: 30, cacheWrite: 0, output: 30, reasoning: 10 };

async function capture(ctx: GatewayAttemptPipelineContext) {
  await createUsageCapturePlugin().phases.after_attempt!(ctx);
}

describe('createUsageCapturePlugin', () => {
  it('normalizes JSON usage onto the attempt and preserves the body', async () => {
    const body = JSON.stringify({ id: 'x', choices: [], usage });
    const ctx = attemptContext(
      new Response(body, { headers: { 'content-type': 'application/json' } }),
    );
    await capture(ctx);
    expect(ctx.attempt.runtimeUsage).toEqual(normalized);
    expect(await ctx.upstreamResponse!.text()).toBe(body);
  });

  it('captures the final SSE usage frame without altering the stream', async () => {
    const stream = [
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
      `data: ${JSON.stringify({ choices: [], usage })}\n\n`,
      'data: [DONE]\n\n',
    ].join('');
    const ctx = attemptContext(
      new Response(stream, { headers: { 'content-type': 'text/event-stream' } }),
    );
    await capture(ctx);
    expect(ctx.attempt.runtimeUsage).toBeUndefined();
    expect(await ctx.upstreamResponse!.text()).toBe(stream);
    expect(ctx.attempt.runtimeUsage).toEqual(normalized);
  });

  it('leaves non-official and failed attempts untouched', async () => {
    const byok = attemptContext(
      new Response(JSON.stringify({ usage }), { headers: { 'content-type': 'application/json' } }),
      'gpt-4.1',
    );
    const original = byok.upstreamResponse;
    await capture(byok);
    expect(byok.upstreamResponse).toBe(original);
    expect(byok.attempt.runtimeUsage).toBeUndefined();

    const failed = attemptContext(new Response('{}', { status: 500 }));
    await capture(failed);
    expect(failed.attempt.runtimeUsage).toBeUndefined();
  });
});
