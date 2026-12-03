import { describe, expect, it } from 'vitest';
import { findingRegressionPriority, findingStage } from './ranking.js';

describe('findingRegressionPriority', () => {
  it('ranks a regressed finding above every other status', () => {
    expect(findingRegressionPriority('regressed')).toBe(1);
  });

  it('gives non-regressed statuses equal baseline priority', () => {
    for (const status of ['unresolved', 'awaiting_verification', 'resolved'] as const) {
      expect(findingRegressionPriority(status)).toBe(0);
    }
  });
});

describe('findingStage', () => {
  it('derives the stage from the builtin finding type', () => {
    expect(findingStage('plan-step-omitted')).toBe('execution');
    expect(findingStage('invalid-tool-precondition')).toBe('execution');
    expect(findingStage('tool-result-misread')).toBe('verification');
  });
});
