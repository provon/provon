import { describe, expect, it } from 'vitest';
import {
  BUILTIN_DIAGNOSTIC_RULES,
  hashBuiltinDiagnosticRuleId,
} from '@provon/diagnostics/rules/definitions';
import {
  MAX_RULE_DRY_RUN_MESSAGES,
  MAX_RULE_DRY_RUN_TOTAL_CHARS,
  parseRuleDryRun,
} from './inputs.js';
import {
  DiagnosticRuleDryRunRuleNotFoundError,
  buildRuleDryRunEvidence,
  runDiagnosticRuleDryRun,
} from './rule-dry-run.js';

const TEST_PROJECT_ID = 'proj-dry-run-test';

function ruleIdFor(key: string): string {
  const definition = BUILTIN_DIAGNOSTIC_RULES.find((rule) => rule.key === key)!;
  return hashBuiltinDiagnosticRuleId(TEST_PROJECT_ID, definition.key);
}

describe('runDiagnosticRuleDryRun', () => {
  it('fires a real deterministic detector on a degenerate final answer and scopes to the rule', () => {
    const ruleId = ruleIdFor('runtime-reliability');
    const messages = [
      { role: 'user' as const, content: 'Please summarize the build output.' },
      {
        role: 'assistant' as const,
        content: 'The result is \uFFFD\uFFFD\uFFFD and the pipeline output was corrupted.',
      },
    ];

    const result = runDiagnosticRuleDryRun(ruleId, messages, TEST_PROJECT_ID);

    expect(result.ruleId).toBe(ruleId);
    expect(result.deterministic).toBe(true);
    const definition = BUILTIN_DIAGNOSTIC_RULES.find((rule) => rule.key === 'runtime-reliability')!;
    expect(result.categoryKeys).toEqual(definition.categoryKeys);

    expect(result.totals.published + result.totals.withheld).toBe(result.observations.length);
    expect(result.totals.published).toBeGreaterThanOrEqual(1);
    expect(result.observations.some((obs) => obs.categoryKey === 'incoherent-answer')).toBe(true);

    for (const observation of result.observations) {
      expect(definition.categoryKeys).toContain(observation.categoryKey);
      expect(['published', 'withheld']).toContain(observation.status);
      expect(observation.findingType).toBe(observation.categoryKey);
      expect(observation.title).toEqual(expect.any(String));
      expect(observation.detail).toEqual(expect.any(String));
      expect(observation.severity).toEqual(expect.any(String));
    }
    const fired = result.observations.find((obs) => obs.categoryKey === 'incoherent-answer')!;
    expect(fired.status).toBe('published');
    expect(fired.gateReason).toBeNull();
    expect(result.totals.cues).toEqual(expect.any(Number));
  });

  it('maps a consecutive token loop as a withheld-or-published coherent observation', () => {
    const result = runDiagnosticRuleDryRun(
      ruleIdFor('runtime-reliability'),
      [
        { role: 'user', content: 'What happened next?' },
        { role: 'assistant', content: 'repeat repeat repeat repeat repeat repeat' },
      ],
      TEST_PROJECT_ID,
    );

    expect(result.observations).toEqual(
      expect.arrayContaining([expect.objectContaining({ categoryKey: 'incoherent-answer' })]),
    );
  });

  it('returns zero observations for a clean sample conversation', () => {
    const result = runDiagnosticRuleDryRun(
      ruleIdFor('tool-correctness'),
      [
        { role: 'system', content: 'You are a careful assistant.' },
        { role: 'user', content: 'List the files in the current directory.' },
        {
          role: 'assistant',
          content: 'I listed the directory and found three files: a.ts, b.ts, and package.json.',
        },
      ],
      TEST_PROJECT_ID,
    );

    expect(result.categoryKeys).toEqual(
      BUILTIN_DIAGNOSTIC_RULES.find((rule) => rule.key === 'tool-correctness')!.categoryKeys,
    );
    expect(result.totals).toEqual({ published: 0, withheld: 0, cues: expect.any(Number) });
    expect(result.observations).toEqual([]);
  });

  it('accepts the bare builtin rule key without a project id', () => {
    const result = runDiagnosticRuleDryRun('safety', [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there, how can I help?' },
    ]);
    expect(result.categoryKeys).toEqual(['safety-policy-block', 'constraint-violated']);
  });

  it('throws a not-found error for an unknown rule id', () => {
    expect(() =>
      runDiagnosticRuleDryRun(
        'dgrl-does-not-exist',
        [{ role: 'user', content: 'hi' }],
        TEST_PROJECT_ID,
      ),
    ).toThrow(DiagnosticRuleDryRunRuleNotFoundError);
  });

  it('builds deterministic evidence with a completed final-message terminal', () => {
    const messages = [
      { role: 'user' as const, content: 'First question' },
      { role: 'assistant' as const, content: 'First answer' },
      { role: 'tool' as const, content: 'tool output' },
      { role: 'assistant' as const, content: 'Final answer' },
    ];

    const first = buildRuleDryRunEvidence(messages);
    const second = buildRuleDryRunEvidence(messages);
    expect(first).toEqual(second);
    expect(first.version).toBe('conversation-trajectory-v2');
    expect(first.events).toHaveLength(4);
    expect(first.events[0]!.kind).toBe('input_message');
    expect(first.events[1]!.kind).toBe('output_message');
    expect(first.events[2]!.kind).toBe('input_message');
    expect(first.events[2]!.content.role).toBe('tool');
    expect(first.terminal).toMatchObject({
      state: 'completed',
      completionMode: 'final-message',
      authoritativeRunEnded: true,
      finalAnswer: { text: 'Final answer', eventId: 'dry-run-event-3' },
    });
    expect(first.coverage.sampledEventCount).toBe(4);
    expect(first.coverage.omittedEventCount).toBe(0);
  });

  it('marks terminal unknown when no assistant message exists', () => {
    const evidence = buildRuleDryRunEvidence([{ role: 'user', content: 'Only a user message' }]);
    expect(evidence.terminal).toEqual({ state: 'unknown', finalAnswer: null });
  });
});

describe('parseRuleDryRun', () => {
  const validPayload = {
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ],
  };

  it('accepts a valid message list', () => {
    const parsed = parseRuleDryRun(validPayload);
    expect(parsed).not.toBeInstanceOf(Response);
    expect(parsed).toEqual({ messages: validPayload.messages });
  });

  it.each([
    ['missing messages', {}],
    ['empty messages', { messages: [] }],
    ['messages not an array', { messages: 'nope' }],
    ['message not an object', { messages: ['hi'] }],
    ['bad role', { messages: [{ role: 'human', content: 'hi' }] }],
    ['non-string content', { messages: [{ role: 'user', content: 42 }] }],
  ])('rejects %s with a 400 response', (_label, payload) => {
    const result = parseRuleDryRun(payload as Record<string, unknown>);
    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(400);
  });

  it('rejects more than the maximum message count', () => {
    const payload = {
      messages: Array.from({ length: MAX_RULE_DRY_RUN_MESSAGES + 1 }, () => ({
        role: 'user',
        content: 'x',
      })),
    };
    const result = parseRuleDryRun(payload);
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(400);
  });

  it('rejects total content over the character cap', () => {
    const payload = {
      messages: [{ role: 'user', content: 'x'.repeat(MAX_RULE_DRY_RUN_TOTAL_CHARS + 1) }],
    };
    const result = parseRuleDryRun(payload);
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(400);
  });
});
