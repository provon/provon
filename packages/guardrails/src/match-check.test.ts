import { describe, expect, it } from 'vitest';
import { prepareGuardrailChecks } from './checks.js';
import { parseJsonRecord } from './json.js';
import type { GuardrailSample } from './check-types.js';
import type { GuardrailRule, GuardrailConfig, GuardrailPosture } from './types.js';

type TestConfig = GuardrailConfig & { posture?: GuardrailPosture };

async function checkRule(input: {
  config: TestConfig;
  plugin: GuardrailRule;
  direction: 'input' | 'output';
  bodyText: string;
  body?: Record<string, unknown> | null;
}) {
  const checks = prepareGuardrailChecks({
    posture: input.config.posture ?? 'enforce',
    rule: input.plugin,
    direction: input.direction,
  });
  const sample: GuardrailSample =
    input.direction === 'input'
      ? {
          direction: 'input',
          bodyText: input.bodyText,
          body: input.body ?? parseJsonRecord(input.bodyText),
          endpoint: null,
        }
      : {
          direction: 'output',
          bodyText: input.bodyText,
          candidate: input.bodyText,
          requestBody: null,
          bufferedStream: false,
          endpoint: null,
        };
  for (const check of checks) {
    const result = await check.check(sample, {
      resolveContextWindow: async () => null,
      now: Date.now,
    });
    if (result.status === 'checked' && result.decisions.length) return result.decisions[0];
  }
  return null;
}

async function evaluateInput(input: {
  config: TestConfig;
  plugins: GuardrailRule[];
  requestBodyText: string;
  requestBody?: Record<string, unknown> | null;
}) {
  const plugin = input.plugins[0];
  if (!plugin) return null;
  return checkRule({
    config: input.config,
    plugin,
    direction: 'input',
    bodyText: input.requestBodyText,
    ...(input.requestBody !== undefined ? { body: input.requestBody } : {}),
  });
}

async function evaluateOutput(input: {
  config: TestConfig;
  plugins: GuardrailRule[];
  responseBodyText: string;
}) {
  const plugin = input.plugins[0];
  if (!plugin) return null;
  return checkRule({
    config: input.config,
    plugin,
    direction: 'output',
    bodyText: input.responseBodyText,
  });
}

describe('Gateway guardrails', () => {
  it('records audit decisions without changing the requested action', async () => {
    const decision = await evaluateInput({
      config: {
        posture: 'audit',
      },
      plugins: [
        {
          id: 'provon.guard.estimated-input-tokens',
          enabled: true,
          config: { action: 'block', limit: 1 },
        },
      ],
      requestBodyText: JSON.stringify({ messages: [{ role: 'user', content: 'hello world' }] }),
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.estimated-input-tokens',
      action: 'audit',
      wouldAction: 'block',
      metric: 'estimated_input_tokens',
    });
  });

  it('matches repeated identical tool calls in the current message window', async () => {
    const toolCall = {
      role: 'assistant',
      tool_calls: [
        {
          function: {
            name: 'search_docs',
            arguments: JSON.stringify({ query: 'retry me' }),
          },
        },
      ],
    };
    const decision = await evaluateInput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.same-tool-call',
          enabled: true,
          config: { action: 'block', maxRepeats: 2, windowMessages: 4 },
        },
      ],
      requestBodyText: JSON.stringify({ messages: [toolCall, toolCall, toolCall] }),
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.same-tool-call',
      action: 'block',
      metric: 'repeat_count',
      value: 3,
      limit: 2,
      evidence: {
        'gen_ai.tool.name': 'search_docs',
      },
    });
  });

  it('transforms max completion tokens by returning an effective request body', async () => {
    const decision = await evaluateInput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.max-completion-tokens',
          enabled: true,
          config: { action: 'transform', limit: 100 },
        },
      ],
      requestBodyText: JSON.stringify({ model: 'gpt-test', max_tokens: 1000 }),
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.max-completion-tokens',
      action: 'transform',
      metric: 'max_tokens',
      value: 1000,
      limit: 100,
    });
    expect(JSON.parse(decision?.replacementBodyText ?? '{}')).toMatchObject({
      max_tokens: 100,
    });
  });

  it('transforms PII in request bodies through a guardrail category Gateway plugin', async () => {
    const decision = await evaluateInput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.pii',
          enabled: true,
          config: { action: 'transform', directions: ['input'] },
        },
      ],
      requestBodyText: JSON.stringify({
        messages: [{ role: 'user', content: 'Email ada@example.com with the receipt.' }],
      }),
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.pii',
      action: 'transform',
      direction: 'input',
      category: 'email',
      metric: 'pii_match_count',
      value: 1,
      limit: 0,
    });
    expect(decision?.replacementBodyText).toContain('<EMAIL_ADDRESS_1>');
    expect(decision?.replacementBodyText).not.toContain('ada@example.com');
  });

  it('transforms PII in response bodies through the response-side evaluator', async () => {
    const decision = await evaluateOutput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.pii',
          enabled: true,
          config: { action: 'transform', directions: ['output'] },
        },
      ],
      responseBodyText: JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Contact ada@example.com.' } }],
      }),
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.pii',
      action: 'transform',
      direction: 'output',
      category: 'email',
      metric: 'pii_match_count',
    });
    expect(decision?.replacementBodyText).toContain('<EMAIL_ADDRESS_1>');
    expect(decision?.replacementBodyText).not.toContain('ada@example.com');
  });

  it('records secret leaks in audit mode as would-action only', async () => {
    const decision = await evaluateOutput({
      config: {
        posture: 'audit',
      },
      plugins: [
        {
          id: 'provon.guard.secret-leak',
          enabled: true,
          config: { action: 'block', directions: ['output'] },
        },
      ],
      responseBodyText: 'The key is sk-abcdefghijklmnopqrstuvwxyz123456',
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.secret-leak',
      action: 'audit',
      wouldAction: 'block',
      direction: 'output',
      category: 'openai_api_key',
      metric: 'secret_match_count',
    });
  });

  it('matches repeated tool errors in the current request messages', async () => {
    const toolError = {
      role: 'tool',
      name: 'search_docs',
      content: 'Error: upstream timeout after 30 seconds',
    };
    const decision = await evaluateInput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.tool-error-loop',
          enabled: true,
          config: { action: 'block', maxRepeats: 2 },
        },
      ],
      requestBodyText: JSON.stringify({ messages: [toolError, toolError, toolError] }),
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.tool-error-loop',
      action: 'block',
      metric: 'error_repeat_count',
      value: 3,
      limit: 2,
      evidence: {
        'gen_ai.tool.name': 'search_docs',
      },
    });
  });

  it('blocks risky tool arguments with configured tool risk rules', async () => {
    const decision = await evaluateInput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.tool-call-denylist',
          enabled: true,
          config: {
            action: 'block',
            rulesJson: JSON.stringify([
              {
                id: 'large-refund',
                tool: 'refund_order',
                field: 'arguments.amount',
                op: 'gt',
                value: 50,
                reason: 'Refunds over 50 require human review',
              },
            ]),
          },
        },
      ],
      requestBodyText: JSON.stringify({
        messages: [
          {
            role: 'assistant',
            tool_calls: [
              {
                function: {
                  name: 'refund_order',
                  arguments: JSON.stringify({ orderId: 'order_1', amount: 75 }),
                },
              },
            ],
          },
        ],
      }),
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.tool-call-denylist',
      action: 'block',
      category: 'tool_call_denylist',
      metric: 'tool_call_denylist_match',
      value: 1,
      limit: 0,
      evidence: {
        'gen_ai.tool.name': 'refund_order',
        'provon.guard.tool_call_denylist.rule_id': 'large-refund',
        'provon.guard.tool_call_denylist.field': 'amount',
        'provon.guard.tool_call_denylist.operator': 'gt',
      },
    });
  });

  it('does not trigger tool risk rules when arguments are within policy', async () => {
    const decision = await evaluateInput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.tool-call-denylist',
          enabled: true,
          config: {
            action: 'block',
            rulesJson: JSON.stringify([
              {
                id: 'large-refund',
                tool: 'refund_order',
                field: 'arguments.amount',
                op: 'gt',
                value: 50,
              },
            ]),
          },
        },
      ],
      requestBodyText: JSON.stringify({
        messages: [
          {
            role: 'assistant',
            tool_calls: [
              {
                function: {
                  name: 'refund_order',
                  arguments: JSON.stringify({ orderId: 'order_1', amount: 25 }),
                },
              },
            ],
          },
        ],
      }),
    });

    expect(decision).toBeNull();
  });

  it('records tool risk rules in audit mode as would-action only', async () => {
    const decision = await evaluateInput({
      config: {
        posture: 'audit',
      },
      plugins: [
        {
          id: 'provon.guard.tool-call-denylist',
          enabled: true,
          config: {
            action: 'block',
            rules: [
              {
                id: 'bulk-email',
                toolPattern: 'send_*',
                field: 'arguments.recipient_count',
                op: 'gte',
                value: 100,
              },
            ],
          },
        },
      ],
      requestBodyText: JSON.stringify({
        messages: [
          {
            role: 'assistant',
            tool_calls: [
              {
                function: {
                  name: 'send_email',
                  arguments: JSON.stringify({ recipient_count: 100 }),
                },
              },
            ],
          },
        ],
      }),
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.tool-call-denylist',
      action: 'audit',
      wouldAction: 'block',
      metric: 'tool_call_denylist_match',
      evidence: {
        'gen_ai.tool.name': 'send_email',
        'provon.guard.tool_call_denylist.rule_id': 'bulk-email',
      },
    });
  });

  it('normalizes over-depth tool call argument strings without stack overflow', async () => {
    const toolCall = {
      role: 'assistant',
      tool_calls: [
        {
          function: {
            name: 'search_docs',
            arguments: nestedObjectJson(20_000),
          },
        },
      ],
    };
    const decision = await evaluateInput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.same-tool-call',
          enabled: true,
          config: { action: 'block', maxRepeats: 2, windowMessages: 4 },
        },
      ],
      requestBodyText: JSON.stringify({ messages: [toolCall, toolCall, toolCall] }),
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.same-tool-call',
      action: 'block',
      metric: 'repeat_count',
      value: 3,
      limit: 2,
    });
  });

  it('normalizes over-depth tool result objects without stack overflow', async () => {
    const toolResult = `{"role":"tool","name":"search_docs","content":${nestedObjectJson(20_000)}}`;
    const decision = await evaluateInput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.repeated-tool-result',
          enabled: true,
          config: { action: 'block', maxRepeats: 2 },
        },
      ],
      requestBodyText: `{"messages":[${toolResult},${toolResult},${toolResult}]}`,
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.repeated-tool-result',
      action: 'block',
      metric: 'repeat_count',
      value: 3,
      limit: 2,
    });
  });

  it('sizes over-depth message history fields without JSON.stringify recursion', async () => {
    const decision = await evaluateInput({
      config: {
        posture: 'enforce',
      },
      plugins: [
        {
          id: 'provon.guard.message-history-size',
          enabled: true,
          config: { action: 'block', maxSystemInstructionChars: 100 },
        },
      ],
      requestBodyText: `{"messages":[{"role":"system","content":${nestedObjectJson(20_000)}}]}`,
    });

    expect(decision).toMatchObject({
      pluginId: 'provon.guard.message-history-size',
      action: 'block',
      metric: 'system_instruction_chars',
      value: 101,
      limit: 100,
    });
  });

  it('detects every sensitive category the literal prefilter can skip', async () => {
    // A detector is skipped when its required literals are absent, so each
    // category needs a positive case proving a skip never hides a real match.
    const cases: ReadonlyArray<{ plugin: string; category: string; value: string }> = [
      { plugin: 'provon.guard.pii', category: 'email', value: 'ada@example.com' },
      { plugin: 'provon.guard.pii', category: 'credit_card', value: '4242 4242 4242 4242' },
      {
        plugin: 'provon.guard.secret-leak',
        category: 'openai_api_key',
        value: 'sk-abcdefghijklmnopqrstuvwxyz123456',
      },
      {
        plugin: 'provon.guard.secret-leak',
        category: 'aws_access_key',
        value: 'AKIAIOSFODNN7EXAMPLE',
      },
      {
        plugin: 'provon.guard.secret-leak',
        category: 'jwt',
        value:
          'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1g',
      },
      {
        plugin: 'provon.guard.secret-leak',
        category: 'private_key',
        value: '-----BEGIN RSA PRIVATE KEY-----MIIBOgIBAAJBAKj3-----END RSA PRIVATE KEY-----',
      },
    ];

    for (const { plugin, category, value } of cases) {
      const decision = await evaluateInput({
        config: { posture: 'enforce' },
        plugins: [{ id: plugin, enabled: true, config: { action: 'block' } }],
        requestBodyText: JSON.stringify({ messages: [{ role: 'user', content: value }] }),
      });
      expect(decision, `${category} must be detected`).toMatchObject({
        pluginId: plugin,
        category,
      });
    }
  });

  it('reports no sensitive match for a body that contains none', async () => {
    for (const id of ['provon.guard.pii', 'provon.guard.secret-leak']) {
      const decision = await evaluateInput({
        config: { posture: 'enforce' },
        plugins: [{ id, enabled: true, config: { action: 'block' } }],
        requestBodyText: JSON.stringify({
          messages: [{ role: 'user', content: 'Summarise the attached report in three bullets.' }],
        }),
      });
      expect(decision, `${id} must not fire`).toBeNull();
    }
  });
});

function nestedObjectJson(depth: number): string {
  return '{"a":'.repeat(depth) + '0' + '}'.repeat(depth);
}

const EMAIL = 'engineer@example.com';

function piiPlugin(config: Record<string, unknown> = {}): GuardrailRule {
  return { id: 'provon.guard.pii', enabled: true, config: { action: 'block', ...config } };
}

const protocolBodies = {
  'chat-completions': (): Record<string, unknown> => ({
    messages: [
      { role: 'user', content: 'summarize this result' },
      { role: 'tool', tool_call_id: 'c', name: 'lookup', content: `contact: ${EMAIL}` },
    ],
  }),
  responses: (): Record<string, unknown> => ({
    input: [
      { role: 'user', content: [{ type: 'input_text', text: 'summarize this result' }] },
      { type: 'function_call_output', call_id: 'c', output: `contact: ${EMAIL}` },
    ],
  }),
  messages: (): Record<string, unknown> => ({
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'summarize this result' }] },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'c',
            content: [{ type: 'text', text: `contact: ${EMAIL}` }],
          },
        ],
      },
    ],
  }),
};

describe('tool-result PII scanning across protocols', () => {
  for (const [protocol, makeBody] of Object.entries(protocolBodies)) {
    it(`blocks PII found in a ${protocol} tool result`, async () => {
      const decision = await evaluateInput({
        config: { posture: 'enforce' },
        plugins: [piiPlugin({ action: 'block' })],
        requestBodyText: JSON.stringify(makeBody()),
      });
      expect(decision).toMatchObject({
        pluginId: 'provon.guard.pii',
        action: 'block',
        category: 'email',
      });
    });
    it(`records a audit verdict on ${protocol}`, async () => {
      const decision = await evaluateInput({
        config: { posture: 'enforce' },
        plugins: [piiPlugin({ action: 'audit' })],
        requestBodyText: JSON.stringify(makeBody()),
      });
      // The plugin only applies replacementBodyText for transform; a audit
      // verdict never changes the forwarded request.
      expect(decision?.action).toBe('audit');
      expect(decision?.category).toBe('email');
    });
    it(`transform: rewrites the ${protocol} body structurally and keeps it re-parseable`, async () => {
      const decision = await evaluateInput({
        config: { posture: 'enforce' },
        plugins: [piiPlugin({ action: 'transform' })],
        requestBodyText: JSON.stringify(makeBody()),
      });
      expect(decision?.action).toBe('transform');
      expect(decision?.replacementBodyText).toBeTruthy();
      expect(decision!.replacementBodyText).not.toContain(EMAIL);
      const reparsed = JSON.parse(decision!.replacementBodyText!) as Record<string, unknown>;
      expect(reparsed).toBeTruthy();
    });
  }
  it('catches unicode-obfuscated PII inside a tool result after JSON parsing', async () => {
    // Wire JSON carries `@` as the unicode escape \u0040. A raw-text regex over
    // the bytes misses it; parsing the body decodes it to `engineer@example.com`.
    const bodyText =
      '{"messages":[{"role":"tool","tool_call_id":"c","content":"reach me at engineer\\u0040example.com"}]}';
    expect(bodyText).not.toContain('@');
    const decision = await checkRule({
      config: { posture: 'enforce' },
      plugin: piiPlugin(),
      direction: 'input',
      bodyText,
    });
    expect(decision?.category).toBe('email');
  });
});

describe('includeToolResults scope', () => {
  it('does not flag PII that only appears in tool results when excluded', async () => {
    for (const makeBody of Object.values(protocolBodies)) {
      const decision = await evaluateInput({
        config: { posture: 'enforce' },
        plugins: [piiPlugin({ includeToolResults: false })],
        requestBodyText: JSON.stringify(makeBody()),
      });
      expect(decision).toBeNull();
    }
  });
  it('still flags PII in the user message while excluding tool results', async () => {
    const body = {
      messages: [
        { role: 'user', content: `my email is ${EMAIL}` },
        { role: 'tool', tool_call_id: 'c', name: 'lookup', content: `also ${EMAIL}` },
      ],
    };
    const decision = await evaluateInput({
      config: { posture: 'enforce' },
      plugins: [piiPlugin({ includeToolResults: false })],
      requestBodyText: JSON.stringify(body),
    });
    expect(decision?.category).toBe('email');
  });
  it('transform rewrite restores original tool-result content untouched', async () => {
    const body = {
      messages: [
        { role: 'user', content: `my email is ${EMAIL}` },
        { role: 'tool', tool_call_id: 'c', name: 'lookup', content: `secret-result ${EMAIL}` },
      ],
    };
    const decision = await evaluateInput({
      config: { posture: 'enforce' },
      plugins: [piiPlugin({ includeToolResults: false, action: 'transform' })],
      requestBodyText: JSON.stringify(body),
    });
    expect(decision?.replacementBodyText).toBeTruthy();
    const rewritten = JSON.parse(decision!.replacementBodyText!) as {
      messages: {
        content: string;
      }[];
    };
    expect(rewritten.messages[1]?.content).toContain(`secret-result ${EMAIL}`);
    expect(rewritten.messages[0]?.content).not.toContain(EMAIL);
  });
});
