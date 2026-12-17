import { describe, expect, it } from 'vitest';
import { injectionFailureDecision, evaluateInjectionTargets } from './target-check.js';
import { resolveInjectionSettings } from './settings.js';

describe('injection failure decisions', () => {
  it('reports cached allow verdicts without inventing a match decision', async () => {
    const cached: boolean[] = [];
    const decisions = await evaluateInjectionTargets({
      posture: 'enforce',
      settings: resolveInjectionSettings({ action: 'block' }),
      pending: [
        {
          target: { text: 'sample', scope: 'user_message', location: null },
          heuristic: { verdict: 'suspicious', category: null, signals: [] },
        },
      ],
      checker: { check: async () => ({ verdict: 'allow', category: null, cached: true }) },
      signal: new AbortController().signal,
      onVerdict: (value) => cached.push(value),
    });
    expect(decisions).toEqual([]);
    expect(cached).toEqual([true]);
  });
  it('does not invent a would-block action for audit-only checker failures', () => {
    const decision = injectionFailureDecision(
      'enforce',
      resolveInjectionSettings({ action: 'audit' }),
      'user_message',
      'checker_unavailable',
    );
    expect(decision.action).toBe('audit');
    expect(decision.wouldAction).toBeUndefined();
  });
});
