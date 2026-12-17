import { describe, expect, it } from 'vitest';
import { createGatewayOutputGuardrailPlugin } from './output.js';
import { GATEWAY_PLUGIN_STATE } from '../state.js';
import { guardrailChecksOf, guardrailDecisionsOf } from './state.js';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';

const schema = {
  type: 'object',
  properties: { count: { type: 'integer', minimum: 1 } },
  required: ['count'],
  additionalProperties: false,
};
const endpoints = [
  {
    path: '/chat/completions',
    request: { response_format: { type: 'json_schema', json_schema: { schema } } },
    response: (text: string) => ({ choices: [{ message: { content: text } }] }),
  },
  {
    path: '/responses',
    request: { text: { format: { type: 'json_schema', schema } } },
    response: (text: string) => ({
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    }),
  },
  {
    path: '/messages',
    request: { output_config: { format: { type: 'json_schema', schema } } },
    response: (text: string) => ({ content: [{ type: 'text', text }] }),
  },
];
async function check(
  path: string,
  body: Record<string, unknown>,
  response: Response,
  rule = 'structured-output',
  mode: 'audit' | 'enforce' = 'enforce',
  params: Record<string, unknown> = {},
) {
  const ctx = {
    path,
    state: new Map(),
    response,
    requestId: 'schema-test',
    parsedRequest: { body, bodyText: JSON.stringify(body) },
    requestBodyText: JSON.stringify(body),
  } as unknown as GatewayPipelineContext;
  ctx.state.set(GATEWAY_PLUGIN_STATE.observability, { guardrails: {} });
  const input = {
    opts: {
      plugins: [
        // Project-wide audit mode was removed; the simulated mode is expressed
        // through the rule's own action.
        {
          id: `provon.guard.${rule}`,
          enabled: true,
          config: { action: mode === 'audit' ? 'audit' : 'block', ...params },
        },
      ],
    },
    maxResponseCaptureBytes: 65536,
    now: Date.now,
    runBackgroundTask: () => {},
  } as unknown as GatewayServiceRequestInput;
  await createGatewayOutputGuardrailPlugin(input).phases.response_transform!(ctx);
  return ctx;
}
describe('declared output schemas', () => {
  it.each([
    {
      path: '/chat/completions',
      body: {
        choices: [
          {
            message: {
              tool_calls: [{ function: { name: 'lookup', arguments: '{"project":"restricted"}' } }],
            },
          },
        ],
      },
    },
    {
      path: '/responses',
      body: {
        output: [{ type: 'function_call', name: 'lookup', arguments: '{"project":"restricted"}' }],
      },
    },
    {
      path: '/messages',
      body: { content: [{ type: 'tool_use', name: 'lookup', input: { project: 'restricted' } }] },
    },
  ])('blocks configured generated tool parameters on $path', async ({ path, body }) => {
    const ctx = await check(
      path,
      {},
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }),
      'tool-call-denylist',
      'enforce',
      { rules: [{ tool: 'lookup', field: 'project', op: 'eq', value: 'restricted' }] },
    );
    expect(ctx.response!.status).toBe(409);
    expect(await ctx.response!.text()).not.toContain('restricted');
    expect(guardrailDecisionsOf(ctx)[0]?.action).toBe('block');
  });
  it.each(['audit', 'enforce'] as const)(
    'checks deny conditions on complete generated SSE tool calls in %s',
    async (mode) => {
      const text =
        [
          {
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    { index: 0, id: 'c', function: { name: 'lookup', arguments: '{"project":' } },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                index: 0,
                delta: { tool_calls: [{ index: 0, function: { arguments: '"restricted"}' } }] },
              },
            ],
          },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join('') + 'data: [DONE]\n\n';
      const ctx = await check(
        '/chat/completions',
        {},
        new Response(text, { headers: { 'content-type': 'text/event-stream' } }),
        'tool-call-denylist',
        mode,
        { rules: [{ tool: 'lookup', field: 'project', op: 'eq', value: 'restricted' }] },
      );
      if (mode === 'enforce') {
        expect(ctx.response!.status).toBe(409);
        expect(await ctx.response!.text()).not.toContain('restricted');
        expect(guardrailDecisionsOf(ctx)[0]?.action).toBe('block');
      } else {
        expect(await ctx.response!.text()).toBe(text);
        for (const task of ctx.state.get('gateway.guardrail_observations') as Promise<void>[])
          await task;
        expect(guardrailDecisionsOf(ctx)[0]?.action).toBe('audit');
      }
    },
  );
  it('allows unmatched generated calls without modifying usage or content', async () => {
    const original = JSON.stringify({
      choices: [
        {
          message: {
            tool_calls: [
              { id: 'c', function: { name: 'lookup', arguments: '{"project":"ordinary"}' } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    });
    const ctx = await check(
      '/chat/completions',
      {},
      new Response(original, { headers: { 'content-type': 'application/json' } }),
      'tool-call-denylist',
      'enforce',
      { rules: [{ tool: 'lookup', field: 'project', op: 'eq', value: 'restricted' }] },
    );
    expect(await ctx.response!.text()).toBe(original);
    expect(guardrailDecisionsOf(ctx)).toEqual([]);
  });
  it('validates Messages tool arguments after content_block_start and JSON deltas', async () => {
    const request = { tools: [{ name: 'count', input_schema: schema }] };
    const events = [
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'c', name: 'count', input: {} },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"count":' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '1}' },
      },
    ];
    const responseText = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
    const ctx = await check(
      '/messages',
      request,
      new Response(responseText, { headers: { 'content-type': 'text/event-stream' } }),
      'tool-arguments',
    );
    expect(ctx.response!.status).toBe(200);
    expect(await ctx.response!.text()).toBe(responseText);
    expect(guardrailChecksOf(ctx)[0]).toMatchObject({ outcome: 'pass' });
  });
  it('runs complete schema audits in the background without gating SSE delivery', async () => {
    const wire = 'data: {"choices":[{"delta":{"content":"{}"}}]}\n\ndata: [DONE]\n\n';
    const ctx = await check(
      '/chat/completions',
      endpoints[0]!.request,
      new Response(wire, { headers: { 'content-type': 'text/event-stream' } }),
      'structured-output',
      'audit',
    );
    expect(await ctx.response!.text()).toBe(wire);
    const tasks = ctx.state.get('gateway.guardrail_observations') as Promise<void>[];
    for (const task of tasks) await task;
    expect(guardrailDecisionsOf(ctx)[0]?.action).toBe('audit');
    expect(guardrailChecksOf(ctx)[0]?.outcome).toBe('match');
  });
  it.each(endpoints)('validates the request schema on $path', async (endpoint) => {
    const good = JSON.stringify(endpoint.response('{"count":1}'));
    const clean = await check(
      endpoint.path,
      endpoint.request,
      new Response(good, { headers: { 'content-type': 'application/json' } }),
    );
    expect(await clean.response!.text()).toBe(good);
    const invalid = await check(
      endpoint.path,
      endpoint.request,
      new Response(JSON.stringify(endpoint.response('{"count":"1"}')), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(invalid.response!.status).toBe(409);
    expect(guardrailDecisionsOf(invalid)[0]?.location?.path).toContain('/count');
  });
  it('does not impose a schema or buffer a stream without a declaration', async () => {
    const text = 'data: {"choices":[{"delta":{"content":"ordinary prose"}}]}\n\n';
    const ctx = await check(
      '/chat/completions',
      {},
      new Response(text, { headers: { 'content-type': 'text/event-stream' } }),
    );
    expect(await ctx.response!.text()).toBe(text);
    expect(guardrailDecisionsOf(ctx)).toEqual([]);
  });
  it('records invalid JSON in audit without changing the response', async () => {
    const body = JSON.stringify(endpoints[0]!.response('not JSON'));
    const ctx = await check(
      '/chat/completions',
      endpoints[0]!.request,
      new Response(body),
      'structured-output',
      'audit',
    );
    expect(await ctx.response!.text()).toBe(body);
    // An intrinsic audit action records observation-only; it does not
    // synthesize a hypothetical block action.
    expect(guardrailChecksOf(ctx)[0]).toMatchObject({
      outcome: 'match',
      action: 'audit',
      wouldAction: undefined,
    });
  });
  it('validates full tool arguments assembled from separate SSE events', async () => {
    const body = { tools: [{ type: 'function', function: { name: 'count', parameters: schema } }] };
    const events = [
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, id: 'c', function: { name: 'count', arguments: '{"count":' } },
              ],
            },
          },
        ],
      },
      {
        choices: [
          { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '0}' } }] } },
        ],
      },
    ];
    const ctx = await check(
      '/chat/completions',
      body,
      new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      }),
      'tool-arguments',
    );
    expect(ctx.response!.status).toBe(409);
    expect(guardrailDecisionsOf(ctx)[0]).toMatchObject({
      category: 'invalid_tool_arguments',
      evidence: { 'provon.guard.schema.keyword': 'minimum' },
    });
  });
  it('blocks tool names not declared by the caller', async () => {
    const body = { tools: [{ type: 'function', function: { name: 'count', parameters: schema } }] };
    const response = {
      choices: [
        { message: { tool_calls: [{ id: 'c', function: { name: 'unknown', arguments: '{}' } }] } },
      ],
    };
    const ctx = await check(
      '/chat/completions',
      body,
      new Response(JSON.stringify(response)),
      'tool-arguments',
    );
    expect(ctx.response!.status).toBe(409);
    expect(guardrailDecisionsOf(ctx)[0]?.evidence?.['provon.guard.schema.reason']).toBe(
      'unknown_tool',
    );
  });
});
