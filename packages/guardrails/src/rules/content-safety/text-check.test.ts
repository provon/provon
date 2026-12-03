import { describe, expect, it } from 'vitest';
import { contentSafetyFailureDecision } from './text-check.js';
import { resolveContentSafetySettings } from './settings.js';

describe('content safety failure decisions', () => {
  it('does not invent a would-block action for audit-only checker failures', () => {
    const decision = contentSafetyFailureDecision(
      'output',
      'enforce',
      resolveContentSafetySettings({ action: 'audit' }),
      'content_safety_checker_unavailable',
    );
    expect(decision.action).toBe('audit');
    expect(decision.wouldAction).toBeUndefined();
  });
});
