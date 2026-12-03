import { describe, it, expect, vi } from 'vitest';
import {
  SemanticModelChecker,
  parseSemanticVerdict,
  SemanticCheckerError,
} from './model-checker.js';
import { normalizeSemanticGuardrailPolicies } from './policy.js';
describe('semantic model checker', () => {
  it('uses the configured policy and forwards cancellation', async () => {
    const invokeModel = vi.fn(async () => '{"verdict":"block","category":"pii"}');
    const checker = new SemanticModelChecker({ invokeModel });
    const [policy] = normalizeSemanticGuardrailPolicies({
      mode: 'enforce',
      config: {
        policies: [
          {
            id: 'p',
            action: 'block',
            model: 'classifier',
            policy: 'never expose private data',
            categories: ['pii'],
          },
        ],
      },
    });
    const signal = new AbortController().signal;
    expect(
      await checker.check({ policy: policy!, context: 'context', segment: 'candidate', signal }),
    ).toEqual({ verdict: 'block', category: 'pii' });
    expect(invokeModel).toHaveBeenCalledWith(
      expect.objectContaining({ signal, model: 'classifier', jsonMode: true }),
    );
  });
  it('rejects invalid structured responses', () => {
    expect(() => parseSemanticVerdict('not json')).toThrow(SemanticCheckerError);
    expect(() => parseSemanticVerdict('{"verdict":"maybe"}')).toThrow(SemanticCheckerError);
    expect(parseSemanticVerdict('{"verdict":"block","category":"unknown"}', ['pii'])).toEqual({
      verdict: 'block',
      category: 'uncategorized',
    });
  });
});
