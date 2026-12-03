import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import type { GatewayPluginConfig } from '@provon/gateway/settings/schema';
import { createGatewayOutputGuardrailPlugin } from './output.js';
import { GATEWAY_PLUGIN_STATE } from '../state.js';
import { GUARDRAIL_STATE, guardrailDecisionsOf } from './state.js';
import { guardrailVerdictCache } from './verdict-cache.js';

beforeEach(() => guardrailVerdictCache(JSON.stringify(['org', 'proj'])).clear());
const encode = (text: string) => new TextEncoder().encode(text);
const rule = (id: string, config: Record<string, unknown>, priority = 0): GatewayPluginConfig => ({
  id,
  enabled: true,
  config,
  priority,
});
const semantic = (policies: Record<string, unknown>[]) =>
  rule('provon.guard.semantic', { policies, caching: false });
const policy = (
  id: string,
  action: 'audit' | 'block' = 'block',
  extra: Record<string, unknown> = {},
) => ({
  id,
  action,
  model: 'checker',
  policy: 'keep the response appropriate',
  directions: ['output'],
  ...extra,
});
const safety = (extra: Record<string, unknown> = {}) =>
  rule('provon.guard.content-safety', {
    model: 'safety',
    action: 'block',
    directions: ['output'],
    caching: false,
    ...extra,
  });
function context(
  response: Response,
  mode: 'audit' | 'enforce' = 'enforce',
): GatewayPipelineContext {
  const body = { messages: [{ role: 'user', content: 'hello' }] };
  const ctx = {
    path: '/chat/completions',
    requestId: 'output-test',
    request: new Request('https://gateway.test/chat/completions'),
    requestContext: {
      organizationId: 'org',
      projectId: 'proj',
      actor: { type: 'api_key', apiKeyId: 'key', apiKeyCapabilities: ['gateway:invoke'] },
    },
    requestBodyText: JSON.stringify(body),
    parsedRequest: { body, bodyText: JSON.stringify(body) },
    startedAtMs: 0,
    attempts: [],
    state: new Map(),
    response,
  } as unknown as GatewayPipelineContext;
  ctx.state.set(GATEWAY_PLUGIN_STATE.observability, { guardrails: { mode } });
  return ctx;
}
function input(
  plugins: GatewayPluginConfig[],
  chat = vi.fn(async () => ({ content: '{"verdict":"allow","category":null}' })),
) {
  const tasks: Promise<void>[] = [];
  return {
    tasks,
    chat,
    value: {
      opts: {
        plugins,
        modelInvoker: { chat, decide: chat, resolveDefaultDecisionModel: async () => null },
      },
      now: Date.now,
      maxResponseCaptureBytes: 1_000_000,
      runBackgroundTask: (task: Promise<void>) => {
        tasks.push(task);
      },
    } as unknown as GatewayServiceRequestInput,
  };
}
const sse = (text: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;

async function waitAudits(ctx: GatewayPipelineContext) {
  // New tasks registered by an audit callback must also be observed.
  const list = ctx.state.get(GUARDRAIL_STATE.observations) as Promise<void>[] | undefined;
  if (list) for (let index = 0; index < list.length; index++) await list[index];
}

describe('decoded output content', () => {
  it('fails closed for escaped incomplete tool argument fragments in chunk mode', async () => {
    const i = input([rule('provon.guard.pii', { action: 'block' })]);
    const event = {
      choices: [
        { delta: { tool_calls: [{ index: 0, function: { arguments: '{"email":"ada\\u0040' } }] } },
      ],
    };
    const ctx = context(
      new Response(`data: ${JSON.stringify(event)}\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    await expect(ctx.response!.text()).rejects.toThrow('guardrail_output_blocked');
    expect(guardrailDecisionsOf(ctx)[0]).toMatchObject({
      action: 'block',
      category: 'incomplete_tool_json',
    });
  });
  it.each([
    {
      path: '/chat/completions',
      response: { choices: [{ message: { content: 'ada@example.com' } }], model: 'contoso' },
    },
    {
      path: '/responses',
      response: {
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ada@example.com' }] }],
        model: 'contoso',
      },
    },
    {
      path: '/messages',
      response: { content: [{ type: 'text', text: 'ada@example.com' }], model: 'contoso' },
    },
  ])('checks decoded JSON values and preserves metadata for $path', async ({ path, response }) => {
    const i = input([
      rule('provon.guard.pii', { action: 'transform' }),
      rule('provon.guard.word-list', { action: 'block', words: ['contoso'] }),
    ]);
    const body = JSON.stringify(response).replace('@', String.fromCharCode(92) + 'u0040');
    const ctx = context(new Response(body, { headers: { 'content-type': 'application/json' } }));
    ctx.path = path;
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(ctx.response!.status).toBe(200);
    const rewritten = await ctx.response!.json();
    expect(JSON.stringify(rewritten)).not.toContain('ada@example.com');
    expect(rewritten).toMatchObject({ model: 'contoso' });
    expect(guardrailDecisionsOf(ctx)[0]?.location?.path).toBeDefined();
  });
  it.each([
    {
      path: '/chat/completions',
      event: (text: string) => ({ choices: [{ index: 0, delta: { content: text } }] }),
    },
    {
      path: '/responses',
      event: (text: string) => ({
        type: 'response.output_text.delta',
        output_index: 0,
        content_index: 0,
        delta: text,
      }),
    },
    {
      path: '/messages',
      event: (text: string) => ({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      }),
    },
  ])('checks text split across separate SSE events for $path', async ({ path, event }) => {
    const i = input([rule('provon.guard.word-list', { action: 'block', words: ['contoso'] })]);
    const ctx = context(new Response(null));
    ctx.path = path;
    const first = encode(`data: ${JSON.stringify(event('conto'))}\n\n`);
    const second = encode(`data: ${JSON.stringify(event('so'))}\n\n`);
    ctx.response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(first);
          controller.enqueue(second);
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    await expect(ctx.response!.text()).rejects.toThrow('guardrail_output_blocked');
    expect(guardrailDecisionsOf(ctx).at(-1)?.action).toBe('block');
  });
  it('decodes nested tool arguments before checking and rewrites only string leaves', async () => {
    const i = input([rule('provon.guard.pii', { action: 'transform' })]);
    const response = {
      choices: [
        {
          message: {
            tool_calls: [
              {
                id: 'call',
                type: 'function',
                function: {
                  name: 'contact',
                  arguments: '{"email":"ada\\u0040example.com","count":2}',
                },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 10 },
    };
    const ctx = context(
      new Response(JSON.stringify(response), { headers: { 'content-type': 'application/json' } }),
    );
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    const rewritten = (await ctx.response!.json()) as typeof response;
    expect(JSON.parse(rewritten.choices[0]!.message.tool_calls[0]!.function.arguments)).toEqual({
      email: '<EMAIL_ADDRESS_1>',
      count: 2,
    });
    expect(rewritten.usage).toEqual(response.usage);
  });
});

describe('guardrail output coordination', () => {
  it('keeps input-only semantic policies off the output path', async () => {
    const i = input([semantic([policy('input', 'block', { directions: ['input'] })])]);
    const ctx = context(new Response('unchanged'));
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(i.chat).not.toHaveBeenCalled();
    expect(await ctx.response!.text()).toBe('unchanged');
  });
  it('blocks unsupported enforcing output endpoints before reading or judging', async () => {
    const i = input([safety()]);
    const cancel = vi.fn();
    const ctx = context(
      new Response(new ReadableStream({ cancel }), {
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    ctx.path = '/unknown';
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(ctx.response!.status).toBe(409);
    expect(cancel).toHaveBeenCalledOnce();
    expect(i.chat).not.toHaveBeenCalled();
  });
  it('retains cache-hit evidence through the online evaluator', async () => {
    const i = input(
      [safety({ caching: true })],
      vi.fn(async () => ({ content: '{"verdict":"block","category":"harassment"}' })),
    );
    for (let index = 0; index < 2; index++) {
      const ctx = context(new Response('candidate'));
      await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
      expect(ctx.response!.status).toBe(409);
      expect(guardrailDecisionsOf(ctx)[0]?.evidence?.['provon.guard.cached']).toBe(
        index === 1 ? true : undefined,
      );
    }
    expect(i.chat).toHaveBeenCalledOnce();
  });
  it('preserves UTF-8 when a codepoint straddles a rewritten chunk', async () => {
    const i = input([rule('provon.guard.pii', { action: 'transform' })]);
    const bytes = encode(sse('你 ada@example.com'));
    const ctx = context(
      new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
            controller.close();
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(await ctx.response!.text()).toBe(sse('你 <EMAIL_ADDRESS_1>'));
  });
  it('continues after audit hits and blocks a later rule', async () => {
    const i = input([
      rule('provon.guard.pii', { action: 'audit' }, 100),
      rule('provon.guard.word-list', { action: 'block', words: ['contoso'] }, 10),
    ]);
    const ctx = context(new Response('ada@example.com recommends contoso'));
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(ctx.response!.status).toBe(409);
    expect(guardrailDecisionsOf(ctx).map((d) => d.action)).toEqual(['audit', 'block']);
  });
  it('composes several non-stream transformations without dropping the body', async () => {
    const i = input([
      rule('provon.guard.pii', { action: 'transform' }, 100),
      rule('provon.guard.word-list', { action: 'transform', words: ['contoso'] }, 10),
    ]);
    const ctx = context(new Response('ada@example.com recommends contoso'));
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    const text = await ctx.response!.text();
    expect(text).toContain('<EMAIL_ADDRESS_1>');
    expect(text).not.toContain('ada@example.com');
    expect(text).not.toContain('contoso');
    expect(guardrailDecisionsOf(ctx)).toHaveLength(2);
  });
  it('allows content-safety output and replays exactly the original body', async () => {
    const i = input([safety()]);
    const text = JSON.stringify({ choices: [{ message: { content: 'fine answer' } }] });
    const ctx = context(new Response(text, { headers: { 'content-type': 'application/json' } }));
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(await ctx.response!.text()).toBe(text);
    expect(i.chat).toHaveBeenCalledOnce();
  });
  it('checks multiple semantic policies and content safety over the same SSE candidate', async () => {
    const i = input([semantic([policy('one'), policy('two')]), safety()]);
    const wire = sse('approved answer');
    const getReader = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encode(wire));
        c.close();
      },
    });
    const read = body.getReader.bind(body);
    body.getReader = ((...args: Parameters<typeof read>) => {
      getReader();
      return read(...args);
    }) as typeof body.getReader;
    const ctx = context(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(getReader).toHaveBeenCalledOnce();
    expect(i.chat).toHaveBeenCalledTimes(3);
    expect(await ctx.response!.text()).toBe(wire);
  });
  it('holds all output until an enforcing checker approves', async () => {
    let approve!: (value: { content: string }) => void;
    const chat = vi.fn(
      () =>
        new Promise<{ content: string }>((resolve) => {
          approve = resolve;
        }),
    );
    const i = input([semantic([policy('one')])], chat);
    const wire = sse('candidate');
    const ctx = context(new Response(wire, { headers: { 'content-type': 'text/event-stream' } }));
    let finished = false;
    const operation = createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    Promise.resolve(operation).then(() => {
      finished = true;
    });
    await vi.waitFor(() => expect(chat).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    approve({ content: '{"verdict":"allow"}' });
    await operation;
    expect(await ctx.response!.text()).toBe(wire);
  });
  it('does not delay audit SSE delivery and records the delayed verdict in exchange state', async () => {
    const checkers: Array<(value: { content: string }) => void> = [];
    const chat = vi.fn(
      () =>
        new Promise<{ content: string }>((resolve) => {
          checkers.push(resolve);
        }),
    );
    const i = input([semantic([policy('audit', 'audit')]), safety({ action: 'audit' })], chat);
    const wire = sse('candidate');
    const ctx = context(
      new Response(wire, { headers: { 'content-type': 'text/event-stream' } }),
      'audit',
    );
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(await ctx.response!.text()).toBe(wire);
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    checkers.forEach((resolve) =>
      resolve({ content: '{"verdict":"block","category":"harassment"}' }),
    );
    await waitAudits(ctx);
    expect(guardrailDecisionsOf(ctx)).toHaveLength(2);
    expect(guardrailDecisionsOf(ctx).every((decision) => decision.action === 'audit')).toBe(true);
  });
  it('records audit content-safety hits without changing textual delivery', async () => {
    const i = input(
      [safety({ action: 'audit' })],
      vi.fn(async () => ({ content: '{"verdict":"block","category":"harassment"}' })),
    );
    const ctx = context(new Response('original body'), 'audit');
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(await ctx.response!.text()).toBe('original body');
    await waitAudits(ctx);
    expect(guardrailDecisionsOf(ctx)).toMatchObject([{ action: 'audit', category: 'harassment' }]);
  });
  it('honors fail-open and fail-closed checker errors', async () => {
    for (const open of [false, true]) {
      const i = input(
        [safety({ onCheckerError: open ? 'open' : 'closed' })],
        vi.fn(async () => {
          throw new Error('unavailable');
        }),
      );
      const ctx = context(new Response('original body'));
      await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
      expect(ctx.response!.status).toBe(open ? 200 : 409);
      if (open) expect(await ctx.response!.text()).toBe('original body');
      expect(guardrailDecisionsOf(ctx)[0]?.action).toBe(open ? 'audit' : 'block');
    }
  });
  it('does not check or rewrite a non-success upstream response', async () => {
    const i = input([semantic([policy('one')]), safety()]);
    const ctx = context(new Response('upstream failure', { status: 502 }));
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(i.chat).not.toHaveBeenCalled();
    expect(await ctx.response!.text()).toBe('upstream failure');
  });
  it('rejects capped buffers without replaying unchecked fragments', async () => {
    const i = input([semantic([policy('one', 'block', { maxSegmentBytes: 1 })])]);
    const ctx = context(
      new Response(sse('too large'), { headers: { 'content-type': 'text/event-stream' } }),
    );
    await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
    expect(ctx.response!.status).toBe(409);
    expect(await ctx.response!.text()).not.toContain('too large');
    expect(i.chat).not.toHaveBeenCalled();
  });
  it('captures real SSE usage when content safety blocks, but not on cache hits', async () => {
    const wire = sse('candidate').replace(
      'data: [DONE]',
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 20 } })}\n\ndata: [DONE]`,
    );
    for (const upstream of [false, true]) {
      const i = input(
        [safety()],
        vi.fn(async () => ({ content: '{"verdict":"block","category":"harassment"}' })),
      );
      const ctx = context(new Response(wire, { headers: { 'content-type': 'text/event-stream' } }));
      if (upstream) ctx.execution = { attempt: { provider: 'openai' } } as never;
      await createGatewayOutputGuardrailPlugin(i.value).phases.response_transform!(ctx);
      expect(ctx.response!.status).toBe(409);
      expect(ctx.state.get(GUARDRAIL_STATE.blockUsage)).toEqual(
        upstream ? expect.objectContaining({ inputTokens: 10, outputTokens: 20 }) : undefined,
      );
    }
  });
});
