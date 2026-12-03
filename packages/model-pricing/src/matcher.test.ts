import { describe, expect, it } from 'vitest';
import { normalizeModelId, normalizeProviderId } from './matcher.js';

describe('model price matcher normalization', () => {
  it('normalizes model ids to lower-case trimmed form', () => {
    expect(normalizeModelId(' Kimi-K2.7-Code ')).toBe('kimi-k2.7-code');
    expect(normalizeModelId('GPT-4O')).toBe('gpt-4o');
  });

  it('normalizes provider ids to lower-case trimmed form', () => {
    expect(normalizeProviderId(' Custom ')).toBe('custom');
    expect(normalizeProviderId('OpenAI')).toBe('openai');
  });
});
