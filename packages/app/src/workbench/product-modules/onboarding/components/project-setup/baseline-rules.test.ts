import { describe, expect, it } from 'vitest';
import { previewGuardrails } from '@provon/guardrails/preview';
import type { GuardrailRule } from '@provon/guardrails/types';
import {
  BASELINE_RULES,
  baselineCheckOutcome,
  baselineCheckRequest,
  baselineRuleActive,
  baselineRulesActive,
} from './baseline-rules';

const secretLeakRule: GuardrailRule = {
  id: 'provon.guard.secret-leak',
  enabled: true,
  config: { action: 'block' },
};

const denylistRule: GuardrailRule = {
  id: 'provon.guard.tool-call-denylist',
  enabled: true,
  config: {
    action: 'block',
    rules: [
      {
        id: 'baseline.shell-catastrophic',
        toolPattern: '*',
        op: 'shell_dangerous',
        category: 'destructive_command',
      },
    ],
  },
};

describe('baseline rules', () => {
  it('tracks the two protections new projects seed enabled', () => {
    expect(BASELINE_RULES.map((rule) => rule.pluginId)).toEqual([
      'provon.guard.secret-leak',
      'provon.guard.tool-call-denylist',
    ]);
  });

  it('requires an enabled Block action and a dangerous-shell deny rule', () => {
    const [secretLeak, destructive] = BASELINE_RULES;
    expect(baselineRuleActive(null, secretLeak!)).toBe(false);
    expect(baselineRuleActive([{ ...secretLeakRule, enabled: false }], secretLeak!)).toBe(false);
    expect(
      baselineRuleActive([{ ...secretLeakRule, config: { action: 'audit' } }], secretLeak!),
    ).toBe(false);
    expect(baselineRuleActive([secretLeakRule], secretLeak!)).toBe(true);

    expect(baselineRuleActive([denylistRule], destructive!)).toBe(true);
    expect(
      baselineRuleActive(
        [{ ...denylistRule, config: { action: 'block', rules: [] } }],
        destructive!,
      ),
    ).toBe(false);
    expect(
      baselineRuleActive(
        [
          {
            ...denylistRule,
            config: {
              action: 'block',
              rules: [{ id: 'no-destructive-shell', tool: 'shell', op: 'exists' }],
            },
          },
        ],
        destructive!,
      ),
    ).toBe(false);
    expect(
      baselineRuleActive(
        [
          {
            ...denylistRule,
            config: {
              action: 'block',
              rules: [{ id: 'shell-only', tool: 'shell', op: 'shell_dangerous' }],
            },
          },
        ],
        destructive!,
      ),
    ).toBe(false);
    expect(
      baselineRuleActive(
        [
          {
            ...denylistRule,
            config: {
              action: 'block',
              rules: [{ id: 'bash-glob', toolPattern: ' Bash* ', op: 'shell_dangerous' }],
            },
          },
        ],
        destructive!,
      ),
    ).toBe(true);
    expect(
      baselineRuleActive(
        [
          {
            ...denylistRule,
            config: {
              action: 'block',
              rulesJson: JSON.stringify([{ id: 'r1', toolPattern: '*', op: 'shell_dangerous' }]),
            },
          },
        ],
        destructive!,
      ),
    ).toBe(true);
    expect(
      baselineRuleActive(
        [{ ...denylistRule, config: { action: 'block', rulesJson: 'not json' } }],
        destructive!,
      ),
    ).toBe(false);
  });

  it('reports both baseline rules active only when each one blocks', () => {
    expect(baselineRulesActive([secretLeakRule, denylistRule])).toBe(true);
    expect(baselineRulesActive([{ ...secretLeakRule, enabled: false }, denylistRule])).toBe(false);
    expect(baselineRulesActive([])).toBe(false);
  });

  it('builds a tool-call dry run without overriding the saved project profile', () => {
    const [secretLeak, destructive] = BASELINE_RULES;
    expect(baselineCheckRequest(secretLeak!)).toEqual({
      direction: 'input',
      target: 'tool_call',
      toolName: 'send_email',
      sample: secretLeak!.sample.arguments,
      posture: 'enforce',
      expected: 'block',
    });
    expect(baselineCheckRequest(destructive!).toolName).toBe('Bash');
    expect(baselineCheckRequest(destructive!).sample).toEqual({ command: 'rm -rf /' });
  });

  it('reads the rule-specific dry-run verdict instead of the overall outcome', () => {
    expect(baselineCheckOutcome([{ pluginId: 'a', verdict: 'block' }], 'a')).toBe('blocked');
    expect(baselineCheckOutcome([{ pluginId: 'a', verdict: 'audit' }], 'a')).toBe('allowed');
    expect(baselineCheckOutcome([{ pluginId: 'a', verdict: 'pass' }], 'a')).toBe('allowed');
    expect(baselineCheckOutcome([{ pluginId: 'a', verdict: 'not_evaluated' }], 'a')).toBe(
      'not_evaluated',
    );
    expect(baselineCheckOutcome([], 'a')).toBe('allowed');
  });

  it('ships samples that the seeded rules actually block', async () => {
    const savedRules = [secretLeakRule, denylistRule];
    for (const definition of BASELINE_RULES) {
      const request = baselineCheckRequest(definition);
      const preview = await previewGuardrails({
        config: {},
        rules: savedRules,
        target: request.target,
        sample: request.sample,
        endpoint: null,
        toolName: request.toolName,
        posture: request.posture,
        expected: request.expected,
      });
      expect(preview.outcome).toBe('blocked');
      expect(preview.blockingDecision?.pluginId).toBe(definition.pluginId);
      const results = preview.checks.map((check) => ({
        pluginId: check.pluginId,
        verdict: check.status === 'not_evaluated' ? 'not_evaluated' : (check.action ?? 'pass'),
      }));
      expect(baselineCheckOutcome(results, definition.pluginId)).toBe('blocked');
    }
  });
});
