import { describe, expect, it } from 'vitest';
import { normalizeGatewayTokenUsage, gatewayUsageFromTokenSegments } from './tokens.js';
describe('Gateway token segments', () => {
  it('subtracts cache and reasoning details from inclusive totals exactly once', () => {
    const raw = {
      inputTokens: 12,
      outputTokens: 6,
      cacheReadInputTokens: 4,
      reasoningOutputTokens: 2,
    };
    const normalized = normalizeGatewayTokenUsage(raw)!;
    expect(normalized).toEqual({ input: 8, cacheRead: 4, cacheWrite: 0, output: 4, reasoning: 2 });
    expect(gatewayUsageFromTokenSegments(normalized)).toMatchObject(raw);
  });
  it('does not invent a zero bill for missing totals', () =>
    expect(normalizeGatewayTokenUsage({ cacheReadInputTokens: 4 })).toBeNull());
  it('rejects inconsistent counts', () => {
    expect(() =>
      normalizeGatewayTokenUsage({ inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 2 }),
    ).toThrow();
    expect(() => normalizeGatewayTokenUsage({ inputTokens: -1, outputTokens: 1 })).toThrow();
  });
});
