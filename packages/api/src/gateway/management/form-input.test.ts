import { describe, expect, it } from 'vitest';
import {
  applyGatewayGuardrails,
  normalizeGatewayGuardrails,
  normalizeGatewayGuardrailsFromJson,
  normalizeGatewayObservability,
  normalizeGatewayObservabilityFromJson,
} from './form-inputs.js';

describe('Gateway workspace input', () => {
  it('normalizes gateway observability form input', () => {
    expect(normalizeGatewayObservability(new FormData())).toEqual({
      traceCapture: {
        mode: 'filtered',
        filters: [],
      },
    });

    const filtered = new FormData();
    filtered.append('traceCaptureMode', 'filtered');
    filtered.append('traceCaptureFilter', 'recovered_request');
    filtered.append('traceCaptureFilter', 'duration_ms');
    filtered.append('traceDurationMs', '12000');
    expect(normalizeGatewayObservability(filtered)).toEqual({
      traceCapture: {
        mode: 'filtered',
        filters: [{ type: 'recovered_request' }, { type: 'duration_ms', op: 'gte', value: 12_000 }],
      },
    });

    const disabled = new FormData();
    disabled.append('traceCaptureMode', 'off');
    expect(normalizeGatewayObservability(disabled)).toEqual({
      traceCapture: { mode: 'off' },
    });
  });

  it.each([undefined, null, {}, { traceCapture: {} }, { traceCapture: { mode: 'invalid' } }])(
    'defaults absent or invalid JSON capture settings to filtered with no diagnostic filters: %j',
    (input) => {
      expect(normalizeGatewayObservabilityFromJson(input)).toEqual({
        traceCapture: {
          mode: 'filtered',
          filters: [],
        },
      });
    },
  );

  it('drops capability evidence fields posted to the observability slice', () => {
    expect(
      normalizeGatewayObservabilityFromJson({
        traceCapture: {
          mode: 'filtered',
          includeModelReviews: false,
          filters: [
            { type: 'blocked_request' },
            { type: 'capability_audit' },
            { type: 'failed_response' },
            { type: 'decision_action', actions: ['block'] },
            { type: 'recovered_request' },
          ],
        },
      }),
    ).toEqual({
      traceCapture: {
        mode: 'filtered',
        filters: [{ type: 'recovered_request' }],
      },
    });
  });

  it.each(['off', 'all', 'filtered'] as const)(
    'keeps JSON and form %s settings aligned',
    (mode) => {
      const form = new FormData();
      form.set('traceCaptureMode', mode);
      expect(normalizeGatewayObservability(form)).toEqual(
        normalizeGatewayObservabilityFromJson({ traceCapture: { mode } }),
      );
    },
  );

  it('normalizes and applies gateway guardrails form input', () => {
    const formData = new FormData();
    formData.append('guardrailMode', 'enforce');
    formData.append('guardrailRule', 'pii');
    formData.append('guardrailRule', 'tool_call_denylist');
    formData.append('guardrailRule', 'estimated_input_tokens');
    formData.append('guardrailRule', 'max_completion_tokens');
    formData.append('guardrailEnabled', 'pii');
    formData.append('guardrailEnabled', 'tool_call_denylist');
    formData.append('guardrailEnabled', 'estimated_input_tokens');
    formData.append('guardrailAction', 'transform');
    formData.append('guardrailAction', 'block');
    formData.append('guardrailAction', 'block');
    formData.append('guardrailAction', 'transform');
    formData.append('guardrailPriority', '50');
    formData.append('guardrailPriority', '75');
    formData.append('guardrailPriority', '100');
    formData.append('guardrailPriority', '200');
    formData.append('guardrailParams', '{}');
    formData.append(
      'guardrailParams',
      '{"rulesJson":"[{\\"id\\":\\"large-refund\\",\\"tool\\":\\"refund_order\\"}]"}',
    );
    formData.append('guardrailParams', '{"limit":64000}');
    formData.append('guardrailParams', '{"limit":8192}');

    const guardrails = normalizeGatewayGuardrails(formData);

    expect(guardrails).toEqual({
      guardrails: { mode: 'enforce' },
      plugins: [
        {
          id: 'provon.guard.pii',
          enabled: true,
          priority: 50,
          config: { action: 'transform' },
        },
        {
          id: 'provon.guard.tool-call-denylist',
          enabled: true,
          priority: 75,
          config: { action: 'block', rulesJson: '[{"id":"large-refund","tool":"refund_order"}]' },
        },
        {
          id: 'provon.guard.estimated-input-tokens',
          enabled: true,
          priority: 100,
          config: { action: 'block', limit: 64000 },
        },
        {
          id: 'provon.guard.max-completion-tokens',
          enabled: false,
          priority: 200,
          config: { action: 'transform', limit: 8192 },
        },
      ],
    });
    expect(applyGatewayGuardrails({ providers: [] }, guardrails)).toEqual({
      providers: [],
      guardrails: { mode: 'enforce' },
      plugins: guardrails.plugins,
    });
  });

  it('defaults guardrail mode to enforce when form field is missing', () => {
    const guardrails = normalizeGatewayGuardrails(new FormData());
    expect(guardrails.guardrails).toEqual({ mode: 'enforce' });
  });

  it('preserves serialized tool-call-denylist rules from JSON input', () => {
    const rulesJson = '[{"id":"large-refund","tool":"refund_order"}]';

    expect(
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'tool_call_denylist',
            enabled: true,
            action: 'block',
            priority: 75,
            params: { rulesJson },
          },
        ],
      }),
    ).toEqual({
      guardrails: { mode: 'enforce' },
      plugins: [
        {
          id: 'provon.guard.tool-call-denylist',
          enabled: true,
          priority: 75,
          config: { action: 'block', rulesJson },
        },
      ],
    });
  });

  it('rejects semantic guardrails without a policies array', () => {
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [{ rule: 'semantic', action: 'block', params: { policy: 'block leaks' } }],
      }),
    ).toThrow(/policies array/);
  });

  it('skips config validation for disabled rules and still rejects on enable', () => {
    const normalized = normalizeGatewayGuardrailsFromJson({
      mode: 'enforce',
      rules: [
        // Incomplete draft config persisted while the rule is switched off.
        {
          rule: 'semantic',
          enabled: false,
          action: 'block',
          params: { policies: [] },
        },
      ],
    });
    const semantic = normalized.plugins.find((plugin) => plugin.id === 'provon.guard.semantic');
    expect(semantic?.enabled).toBe(false);
    expect(semantic?.config).toMatchObject({ policies: [] });

    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'semantic',
            enabled: true,
            action: 'block',
            params: { policies: [] },
          },
        ],
      }),
    ).toThrow(/policies array/);
  });

  it('rejects malformed semantic policies and non audit/block actions', () => {
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'semantic',
            action: 'transform',
            params: {
              policies: [{ id: 'p1', action: 'block', model: 'm', policy: 'p' }],
            },
          },
        ],
      }),
    ).toThrow(/provon\.guard\.semantic does not support action 'transform'/);
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'semantic',
            action: 'block',
            params: { policies: [{ id: 'p1', action: 'block', model: 'm' }] },
          },
        ],
      }),
    ).toThrow(/policy text/);
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'semantic',
            action: 'block',
            params: {
              policies: [
                { id: 'p1', action: 'block', model: 'm', policy: 'a' },
                { id: 'p1', action: 'block', model: 'm2', policy: 'b' },
              ],
            },
          },
        ],
      }),
    ).toThrow(/duplicate semantic policy id/);
  });

  it('normalizes valid multi-policy semantic config including fail policy', () => {
    expect(
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        parallelChecks: true,
        rules: [
          {
            rule: 'semantic',
            enabled: true,
            action: 'block',
            priority: 695,
            params: {
              policies: [
                {
                  id: 'leak',
                  action: 'block',
                  model: 'm',
                  policy: 'block leaks',
                  onCheckerError: 'open',
                  directions: ['output'],
                },
                { id: 'tone', action: 'audit', model: 'm2', policy: 'keep tone' },
              ],
            },
          },
        ],
      }),
    ).toEqual({
      guardrails: { mode: 'enforce', parallelChecks: true },
      plugins: [
        {
          id: 'provon.guard.semantic',
          enabled: true,
          priority: 695,
          config: {
            action: 'block',
            policies: [
              {
                id: 'leak',
                action: 'block',
                model: 'm',
                policy: 'block leaks',
                onCheckerError: 'open',
                directions: ['output'],
              },
              { id: 'tone', action: 'audit', model: 'm2', policy: 'keep tone' },
            ],
          },
        },
      ],
    });
  });

  it('validates the injection guardrail params', () => {
    const valid = normalizeGatewayGuardrailsFromJson({
      mode: 'enforce',
      rules: [
        {
          rule: 'injection',
          action: 'block',
          params: {
            model: 'checker',
            onCheckerError: 'open',
            categories: ['instruction_override', 'indirect_injection'],
            scanToolResults: true,
          },
        },
      ],
    });
    expect(valid.plugins[0]).toMatchObject({
      id: 'provon.guard.injection',
      config: expect.objectContaining({ action: 'block', model: 'checker' }),
    });

    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [{ rule: 'injection', action: 'transform', params: { model: 'checker' } }],
      }),
    ).toThrow(/provon\.guard\.injection does not support action 'transform'/);
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [{ rule: 'injection', action: 'block', params: { categories: ['made-up'] } }],
      }),
    ).toThrow(/unknown injection guardrail category/);
  });

  it('validates the word-list, leakage and content-safety guardrail params', () => {
    const valid = normalizeGatewayGuardrailsFromJson({
      mode: 'enforce',
      rules: [
        {
          rule: 'word_list',
          action: 'transform',
          params: { words: ['contoso', 'secret project'], maxEditDistance: 2 },
        },
        {
          rule: 'system_prompt_leakage',
          action: 'block',
          params: { similarityThreshold: 80 },
        },
        {
          rule: 'content_safety',
          action: 'block',
          params: { model: 'checker', onCheckerError: 'open', caching: false },
        },
      ],
    });
    expect(valid.plugins.map((plugin) => plugin.id)).toEqual([
      'provon.guard.word-list',
      'provon.guard.system-prompt-leak',
      'provon.guard.content-safety',
    ]);

    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [{ rule: 'word_list', action: 'block', params: { words: [] } }],
      }),
    ).toThrow(/non-empty params.words/);
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          { rule: 'word_list', action: 'block', params: { words: ['ok'], maxEditDistance: 5 } },
        ],
      }),
    ).toThrow(/maxEditDistance/);
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          { rule: 'system_prompt_leakage', action: 'block', params: { similarityThreshold: 150 } },
        ],
      }),
    ).toThrow(/similarityThreshold/);
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'system_prompt_leakage',
            action: 'transform',
            params: { similarityThreshold: 70 },
          },
        ],
      }),
    ).toThrow(/does not support action 'transform'/);
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [{ rule: 'content_safety', action: 'block', params: { onCheckerError: 'maybe' } }],
      }),
    ).toThrow(/onCheckerError/);
  });

  it('rejects unknown guardrail categories from JSON input with a 400-class error', () => {
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'pii',
            enabled: true,
            action: 'block',
            params: { categories: ['email', 'emal'] },
          },
        ],
      }),
    ).toThrow(/unknown pii guardrail category/);

    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'secret_leak',
            enabled: true,
            action: 'block',
            params: { categories: ['jwt', 'phone'] },
          },
        ],
      }),
    ).toThrow(/unknown secret guardrail category/);
  });

  it('rejects unknown guardrail categories from multipart form params', () => {
    const formData = new FormData();
    formData.append('guardrailMode', 'enforce');
    formData.append('guardrailRule', 'pii');
    formData.append('guardrailEnabled', 'pii');
    formData.append('guardrailAction', 'block');
    formData.append('guardrailParams', '{"categories":["credit_card","ssn","ipv4","phone"]}');

    expect(() => normalizeGatewayGuardrails(formData)).toThrow(/unknown pii guardrail category/);
  });

  it('rejects unknown stream modes from JSON and accepts segment mode from form input', () => {
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'pii',
            enabled: true,
            action: 'block',
            params: { streamMode: 'inline' },
          },
        ],
      }),
    ).toThrow(/streamMode must be 'chunk' or 'segment'/);

    const formData = new FormData();
    formData.append('guardrailMode', 'enforce');
    formData.append('guardrailRule', 'pii');
    formData.append('guardrailEnabled', 'pii');
    formData.append('guardrailAction', 'block');
    formData.append('guardrailParams', '{"streamMode":"segment"}');
    expect(() => normalizeGatewayGuardrails(formData)).not.toThrow();
  });

  it('rejects unknown redaction modes from JSON input and accepts valid ones from form input', () => {
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'pii',
            enabled: true,
            action: 'transform',
            params: { redactionMode: 'stable' },
          },
        ],
      }),
    ).toThrow(/redactionMode must be one of placeholder, masking, pseudonymization/);

    for (const redactionMode of ['placeholder', 'masking', 'pseudonymization']) {
      const formData = new FormData();
      formData.append('guardrailMode', 'enforce');
      formData.append('guardrailRule', 'pii');
      formData.append('guardrailEnabled', 'pii');
      formData.append('guardrailAction', 'transform');
      formData.append('guardrailParams', JSON.stringify({ redactionMode }));
      expect(() => normalizeGatewayGuardrails(formData), redactionMode).not.toThrow();
    }
  });

  it('rejects non-boolean unmask values', () => {
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [
          {
            rule: 'pii',
            enabled: true,
            action: 'transform',
            params: { unmask: 'yes' },
          },
        ],
      }),
    ).toThrow(/unmask must be a boolean/);

    const formData = new FormData();
    formData.append('guardrailMode', 'enforce');
    formData.append('guardrailRule', 'pii');
    formData.append('guardrailEnabled', 'pii');
    formData.append('guardrailAction', 'transform');
    formData.append('guardrailParams', '{"unmask":false}');
    expect(() => normalizeGatewayGuardrails(formData)).not.toThrow();
  });

  it('rejects unsupported rule actions at write time instead of coercing them', () => {
    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [{ rule: 'same_tool_call', enabled: true, action: 'transform' }],
      }),
    ).toThrow(/does not support action 'transform'/);

    expect(() =>
      normalizeGatewayGuardrailsFromJson({
        mode: 'enforce',
        rules: [{ rule: 'pii', enabled: true, action: 'log_only' }],
      }),
    ).toThrow(/action must be one of/);
  });

  it('rejects an unknown form action before it can be defaulted to audit', () => {
    const formData = new FormData();
    formData.append('guardrailMode', 'enforce');
    formData.append('guardrailRule', 'pii');
    formData.append('guardrailEnabled', 'pii');
    formData.append('guardrailAction', 'log_only');
    formData.append('guardrailParams', '{}');

    expect(() => normalizeGatewayGuardrails(formData)).toThrow(/action must be one of/);
  });

  it('preserves disabled drafts consistently across JSON and multipart input', () => {
    const params = { categories: ['unfinished'], redactionMode: 'unfinished' };
    const json = normalizeGatewayGuardrailsFromJson({
      rules: [{ rule: 'pii', enabled: false, action: 'transform', params }],
    });
    const form = new FormData();
    form.append('guardrailRule', 'pii');
    form.append('guardrailAction', 'transform');
    form.append('guardrailParams', JSON.stringify(params));
    expect(normalizeGatewayGuardrails(form)).toEqual(json);
  });
  it('rejects an enabled semantic form rule with omitted required policies', () => {
    const form = new FormData();
    form.append('guardrailRule', 'semantic');
    form.append('guardrailEnabled', 'semantic');
    form.append('guardrailAction', 'block');
    expect(() => normalizeGatewayGuardrails(form)).toThrow(/requires a non-empty policies array/);
  });
  it('keeps accepting descriptor-unsupported actions on disabled draft rules', () => {
    const normalized = normalizeGatewayGuardrailsFromJson({
      mode: 'enforce',
      rules: [{ rule: 'same_tool_call', enabled: false, action: 'transform' }],
    });

    expect(normalized.plugins).toEqual([
      {
        id: 'provon.guard.same-tool-call',
        enabled: false,
        config: { action: 'transform' },
      },
    ]);
  });
});
