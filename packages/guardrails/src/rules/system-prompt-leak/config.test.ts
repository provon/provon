import { describe, expect, it } from 'vitest';
import { assertSystemPromptLeakParams } from './config.js';
describe('assertSystemPromptLeakParams', () => {
  it('rejects thresholds outside the 0–100 integer range', () => {
    expect(() => assertSystemPromptLeakParams({ similarityThreshold: 101 })).toThrow(
      /similarityThreshold/,
    );
    expect(() => assertSystemPromptLeakParams({ similarityThreshold: 0.5 })).toThrow(
      /similarityThreshold/,
    );
    expect(() => assertSystemPromptLeakParams(undefined)).not.toThrow();
    expect(() => assertSystemPromptLeakParams({ similarityThreshold: 70 })).not.toThrow();
  });
});
